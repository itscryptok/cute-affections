// Batch 3 unit tests: avatar validation/EXIF strip + onboarding checklist.
// Run: node --test tests/profile-onboarding.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  detectImageFormat, imageDimensions, stripImageMetadata,
  processAvatarDataUrl, AVATAR_MAX_BYTES,
} from '../src/lib/avatar.js';
import { onboardingChecklist } from '../src/lib/onboarding.js';

const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;
async function makeImage(format, w = 800, h = 600) {
  const img = sharp({ create: { width: w, height: h, channels: 3, background: { r: 124, g: 92, b: 214 } } });
  return img[format]().toBuffer();
}

test('detectImageFormat by magic bytes only', async () => {
  assert.equal(detectImageFormat(await makeImage('jpeg')), 'jpeg');
  assert.equal(detectImageFormat(await makeImage('png')), 'png');
  assert.equal(detectImageFormat(await makeImage('webp')), 'webp');
  assert.equal(detectImageFormat(Buffer.from('GIF89a................')), null);
  assert.equal(detectImageFormat(Buffer.from('not an image at all')), null);
});

test('imageDimensions from headers', async () => {
  assert.deepEqual(imageDimensions(await makeImage('png', 640, 480), 'png'), { width: 640, height: 480 });
  assert.deepEqual(imageDimensions(await makeImage('jpeg', 320, 240), 'jpeg'), { width: 320, height: 240 });
  assert.deepEqual(imageDimensions(await makeImage('webp', 200, 100), 'webp'), { width: 200, height: 100 });
});

test('processAvatarDataUrl resizes to <=512 and strips EXIF', async () => {
  const withExif = await sharp({ create: { width: 1000, height: 500, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .withExif({ IFD0: { Copyright: 'secret-location' } }).jpeg().toBuffer();
  assert.ok(withExif.includes(Buffer.from('Exif')), 'fixture carries EXIF');
  const r = await processAvatarDataUrl(dataUrl('image/jpeg', withExif));
  assert.equal(r.ok, true);
  assert.match(r.dataUrl, /^data:image\/jpeg;base64,/);
  const out = Buffer.from(r.dataUrl.split(',')[1], 'base64');
  assert.ok(!out.includes(Buffer.from('Exif')), 'EXIF stripped');
  assert.ok(!out.includes(Buffer.from('secret-location')), 'EXIF payload gone');
  const meta = await sharp(out).metadata();
  assert.ok(meta.width <= 512 && meta.height <= 512, `resized: ${meta.width}x${meta.height}`);
  assert.equal(meta.exif, undefined);
});

test('png and webp uploads accepted, re-encoded', async () => {
  for (const [fmt, mime] of [['png', 'image/png'], ['webp', 'image/webp']]) {
    const r = await processAvatarDataUrl(dataUrl(mime, await makeImage(fmt)));
    assert.equal(r.ok, true, fmt);
    assert.match(r.dataUrl, /^data:image\/jpeg;base64,/);
  }
});

test('oversize (>2MB) rejected 413 before decode', async () => {
  const big = Buffer.alloc(AVATAR_MAX_BYTES + 1);
  big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  const r = await processAvatarDataUrl(dataUrl('image/jpeg', big));
  assert.equal(r.ok, false);
  assert.equal(r.status, 413);
  assert.match(r.error, /max 2MB/);
});

test('wrong type / mismatched type rejected', async () => {
  const gif = Buffer.from('GIF89a' + '.'.repeat(100));
  assert.equal((await processAvatarDataUrl(dataUrl('image/png', gif))).ok, false);
  const png = await makeImage('png');
  const mismatch = await processAvatarDataUrl(dataUrl('image/jpeg', png));
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /does not match/);
  assert.equal((await processAvatarDataUrl('data:image/gif;base64,R0lGODlh')).ok, false);
  assert.equal((await processAvatarDataUrl('https://example.com/a.jpg')).ok, false);
  assert.equal((await processAvatarDataUrl('')).ok, false);
});

test('decompression-bomb dimensions rejected', async () => {
  const png = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(13, 8); png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(20000, 16); png.writeUInt32BE(20000, 20);
  const r = await processAvatarDataUrl(dataUrl('image/png', png));
  assert.equal(r.ok, false);
  assert.match(r.error, /dimensions/);
});

test('stripImageMetadata fallback removes EXIF/text chunks', async () => {
  // JPEG with an inserted APP1 Exif segment
  const jpg = await makeImage('jpeg', 100, 100);
  const exifPayload = Buffer.concat([Buffer.from('Exif\0\0'), Buffer.alloc(20, 7)]);
  const seg = Buffer.alloc(4 + exifPayload.length);
  seg[0] = 0xff; seg[1] = 0xe1; seg.writeUInt16BE(exifPayload.length + 2, 2);
  exifPayload.copy(seg, 4);
  const dirty = Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]);
  const clean = stripImageMetadata(dirty, 'jpeg');
  assert.ok(!clean.includes(Buffer.from('Exif')));
  assert.equal(detectImageFormat(clean), 'jpeg');
  await sharp(clean).metadata(); // still decodable

  // PNG with tEXt chunk
  const pngBuf = await makeImage('png', 100, 100);
  const text = Buffer.from('Comment\0secret');
  const chunk = Buffer.alloc(12 + text.length);
  chunk.writeUInt32BE(text.length, 0); chunk.write('tEXt', 4, 'ascii'); text.copy(chunk, 8);
  const dirtyPng = Buffer.concat([pngBuf.subarray(0, 33), chunk, pngBuf.subarray(33)]);
  const cleanPng = stripImageMetadata(dirtyPng, 'png');
  assert.ok(!cleanPng.includes(Buffer.from('secret')));
  await sharp(cleanPng).metadata();
});

test('CAF checklist: percent over 4 actionable steps, KYC placeholder excluded', () => {
  const base = { role: 'CAF', priceCents: null };
  let ob = onboardingChecklist(base);
  assert.equal(ob.percent, 0);
  assert.equal(ob.complete, false);
  assert.equal(ob.total, 4);
  assert.equal(ob.items.find(i => i.key === 'kyc').placeholder, true);

  ob = onboardingChecklist({ ...base, profileSetupAt: new Date(), availabilitySetupAt: new Date() });
  assert.equal(ob.percent, 50);

  // explicit "none" price choice counts
  ob = onboardingChecklist({ ...base, profileSetupAt: new Date(), availabilitySetupAt: new Date(), priceChoiceMadeAt: new Date() });
  assert.equal(ob.percent, 75);
  assert.match(ob.items.find(i => i.key === 'price').detail, /No preferred amount/);

  ob = onboardingChecklist({ ...base, priceCents: 2000, profileSetupAt: new Date(), availabilitySetupAt: new Date(), priceChoiceMadeAt: new Date(), conductAttestedAt: new Date() });
  assert.equal(ob.percent, 100);
  assert.equal(ob.complete, true);
  assert.match(ob.items.find(i => i.key === 'price').detail, /\$20\/month/);
});

test('Friend checklist: profile + email', () => {
  let ob = onboardingChecklist({ role: 'CLIENT' });
  assert.equal(ob.total, 2);
  assert.equal(ob.percent, 0);
  ob = onboardingChecklist({ role: 'CLIENT', profileSetupAt: new Date(), emailVerifiedAt: new Date() });
  assert.equal(ob.percent, 100);
  assert.equal(ob.complete, true);
  assert.equal(onboardingChecklist(null), null);
});
