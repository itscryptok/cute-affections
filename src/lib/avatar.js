// Avatar upload processing (Batch 3, Dec 18 2026).
// Rules: image only (jpg/png/webp), max 2MB upload, stored as a resized
// data URL in the existing DB ($0, no new storage service). The client
// resizes/compresses before sending; the server re-validates type by magic
// bytes (never trusts the declared MIME), re-encodes with sharp when
// available (resize <=512px, EXIF/metadata stripped, orientation applied),
// and falls back to pure-JS EXIF-segment stripping if sharp is unavailable.
// Moderation choice (stated in UI): a new avatar shows immediately and is
// flagged PENDING_REVIEW in the admin queue; an admin can approve or remove.
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_MAX_DIM = 512;
const MAX_INPUT_DIM = 12000; // decompression-bomb guard

export function detectImageFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

// Parse pixel dimensions from headers only (no decode). Returns null when
// the header cannot be read; callers treat that as invalid.
export function imageDimensions(buf, format) {
  try {
    if (format === 'png') {
      if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (format === 'jpeg') {
      let off = 2;
      while (off + 4 <= buf.length) {
        if (buf[off] !== 0xff) return null;
        const marker = buf[off + 1];
        if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS before SOF
        const len = buf.readUInt16BE(off + 2);
        if (len < 2 || off + 2 + len > buf.length) return null;
        // SOF0/SOF1/SOF2 carry dimensions
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
        }
        off += 2 + len;
      }
      return null;
    }
    if (format === 'webp') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      }
      if (chunk === 'VP8 ') {
        // lossy: frame tag (3) + magic 9d 01 2a (3) + scale/dims (4)
        if (!(buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a)) return null;
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (chunk === 'VP8L') {
        if (buf[20] !== 0x2f) return null;
        const bits = buf.readUInt32LE(21);
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
      }
      return null;
    }
  } catch { return null; }
  return null;
}

// Pure-JS metadata strip (fallback path; sharp re-encode is primary).
// JPEG: drop APP1 (EXIF/XMP) and APP13 (Photoshop/IPTC) + COM segments.
// PNG: keep only critical chunks + tRNS (drop eXIf/tEXt/iTXt/zTXt etc).
// WebP: drop EXIF/XMP chunks and clear their VP8X feature flags.
export function stripImageMetadata(buf, format) {
  if (format === 'jpeg') {
    const parts = [buf.subarray(0, 2)];
    let off = 2;
    while (off + 4 <= buf.length) {
      if (buf[off] !== 0xff) break;
      const marker = buf[off + 1];
      if (marker === 0xda) { parts.push(buf.subarray(off)); off = buf.length; break; } // SOS: rest is scan data
      const len = buf.readUInt16BE(off + 2);
      if (len < 2 || off + 2 + len > buf.length) break;
      const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe;
      if (!drop) parts.push(buf.subarray(off, off + 2 + len));
      off += 2 + len;
    }
    if (off < buf.length && parts.length === 1) return buf; // unparseable: leave as-is
    return Buffer.concat(parts);
  }
  if (format === 'png') {
    const keep = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS']);
    const parts = [buf.subarray(0, 8)];
    let off = 8;
    while (off + 12 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.toString('ascii', off + 4, off + 8);
      if (off + 12 + len > buf.length) break;
      if (keep.has(type)) parts.push(buf.subarray(off, off + 12 + len));
      off += 12 + len;
      if (type === 'IEND') break;
    }
    return Buffer.concat(parts);
  }
  if (format === 'webp') {
    const parts = [];
    let off = 12;
    let bodyLen = 0;
    while (off + 8 <= buf.length) {
      const type = buf.toString('ascii', off, off + 4);
      const len = buf.readUInt32LE(off + 4);
      const total = 8 + len + (len % 2);
      if (off + total > buf.length) break;
      if (type !== 'EXIF' && type !== 'XMP ') {
        let chunk = Buffer.from(buf.subarray(off, off + total));
        if (type === 'VP8X' && chunk.length >= 12) chunk[8] &= ~0x0c; // clear EXIF|XMP flags
        parts.push(chunk);
        bodyLen += chunk.length;
      }
      off += total;
    }
    if (!parts.length) return buf;
    const head = Buffer.alloc(12);
    head.write('RIFF', 0, 'ascii');
    head.writeUInt32LE(4 + bodyLen, 4);
    head.write('WEBP', 8, 'ascii');
    return Buffer.concat([head, ...parts]);
  }
  return buf;
}

const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Validate + process an uploaded avatar data URL.
// Returns { ok:true, dataUrl, format, bytes } or { ok:false, error, status }.
export async function processAvatarDataUrl(dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) return { ok: false, status: 400, error: 'Avatar must be a JPG, PNG or WebP image.' };
  const declared = m[1] === 'jpg' ? 'jpeg' : m[1];
  let buf;
  try { buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64'); } catch { buf = null; }
  if (!buf || !buf.length) return { ok: false, status: 400, error: 'Avatar image could not be read.' };
  if (buf.length > AVATAR_MAX_BYTES) {
    return { ok: false, status: 413, error: 'Avatar image is too large — max 2MB. Please choose a smaller image.' };
  }
  const format = detectImageFormat(buf);
  if (!format) return { ok: false, status: 400, error: 'Avatar must be a JPG, PNG or WebP image.' };
  if (format !== declared) {
    return { ok: false, status: 400, error: 'Avatar file type does not match its contents. Please upload a real JPG, PNG or WebP.' };
  }
  const dims = imageDimensions(buf, format);
  if (!dims || !dims.width || !dims.height) {
    return { ok: false, status: 400, error: 'Avatar image could not be read. Please try another JPG, PNG or WebP.' };
  }
  if (dims.width > MAX_INPUT_DIM || dims.height > MAX_INPUT_DIM) {
    return { ok: false, status: 400, error: 'Avatar image dimensions are too large. Please choose a smaller image.' };
  }
  // Primary: sharp re-encode — applies EXIF orientation, resizes to
  // <=512px, and drops all metadata (EXIF/GPS included).
  try {
    const sharp = (await import('sharp')).default;
    const out = await sharp(buf, { limitInputPixels: MAX_INPUT_DIM * MAX_INPUT_DIM })
      .rotate()
      .resize(AVATAR_MAX_DIM, AVATAR_MAX_DIM, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
    return { ok: true, format: 'jpeg', bytes: out.length, dataUrl: `data:image/jpeg;base64,${out.toString('base64')}` };
  } catch { /* fall through to pure-JS strip */ }
  const stripped = stripImageMetadata(buf, format);
  return { ok: true, format, bytes: stripped.length, dataUrl: `data:${MIME[format]};base64,${stripped.toString('base64')}` };
}
