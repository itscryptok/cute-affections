// Structured server logging + recent-error ring (Batch 7, Dec 18 2026).
//
// Every server error is emitted as ONE JSON line on the console (Render log
// stream) with a timestamp, scope, request id (when known) and a scrubbed
// message/stack, and is also kept in a small in-memory ring buffer so an
// admin can see recent errors at GET /api/admin/errors without opening the
// Render dashboard. The ring is per-instance and resets on restart/deploy/
// free-tier sleep — it is a lightweight triage aid, not an audit trail
// (AdminAuditLog in the DB is the durable record for admin actions).
//
// No secrets: messages/stacks are scrubbed for connection strings, bearer
// tokens and key=value credentials before logging or storing, and request
// paths are stored without their query string (verify/reset tokens travel
// in URLs). No next/* or Node-only imports (globalThis.crypto), so it is
// unit-testable in plain Node and safe to import from instrumentation.js,
// which Next also compiles for the edge runtime.

export const ERROR_RING_CAPACITY = 100;

const g = globalThis;
if (!Array.isArray(g.__caErrorRing)) g.__caErrorRing = [];
const ring = g.__caErrorRing;

const SCRUBBERS = [
  // postgres://user:pass@host/db and friends
  [/\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"]+/gi, '$1://[redacted]'],
  // Authorization: Bearer xxx / Bearer xxx
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [redacted]'],
  // key=value / key: value credentials
  [/\b(password|passwd|secret|token|api[_-]?key|authorization|cookie|session)\b(\s*[:=]\s*)[^\s,;'"&]+/gi, '$1$2[redacted]'],
  // email addresses (personal info must not reach logs/error ring)
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[redacted-email]'],
  // long opaque blobs (hashes, signed tokens) — keep short ids readable
  [/\b[A-Za-z0-9_-]{48,}\b/g, '[redacted-long-value]'],
];

export function scrubText(value, maxLen = 500) {
  let text = String(value == null ? '' : value);
  for (const [re, replacement] of SCRUBBERS) text = text.replace(re, replacement);
  if (text.length > maxLen) text = text.slice(0, maxLen) + '…[truncated]';
  return text;
}

// Path only, never the query string (tokens travel in verify/reset links).
export function scrubPath(value) {
  if (!value) return null;
  const path = String(value).split('?')[0].split('#')[0];
  return scrubText(path, 300) || null;
}

export function newRequestId() {
  try { return globalThis.crypto.randomUUID(); } catch { return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;
export function validRequestId(value) {
  return typeof value === 'string' && REQUEST_ID_RE.test(value) ? value : null;
}

// Accepts a Request, a Headers-like object, or a plain header map.
export function requestIdFrom(source) {
  try {
    const headers = source && source.headers ? source.headers : source;
    const raw = headers && typeof headers.get === 'function'
      ? headers.get('x-request-id')
      : headers && (headers['x-request-id'] || headers['X-Request-Id']);
    return validRequestId(raw) || newRequestId();
  } catch { return newRequestId(); }
}

function baseEntry(level, scope, ctx = {}) {
  return {
    ts: new Date().toISOString(),
    level,
    service: 'cute-affections-api',
    scope: scrubText(scope || 'server', 80),
    requestId: validRequestId(ctx.requestId) || null,
    method: ctx.method ? scrubText(ctx.method, 10) : null,
    path: scrubPath(ctx.path),
    status: Number.isFinite(ctx.status) ? ctx.status : null,
  };
}

// Structured info/warn line. Not kept in the error ring.
export function logEvent(level, scope, message, ctx = {}) {
  const entry = { ...baseEntry(level === 'warn' ? 'warn' : 'info', scope, ctx), message: scrubText(message) };
  (level === 'warn' ? console.warn : console.log)(JSON.stringify(entry));
  return entry;
}

// Structured error line + ring entry. `error` may be an Error or anything.
export function logError(scope, error, ctx = {}) {
  const err = error instanceof Error ? error : new Error(error == null ? 'unknown error' : String(error));
  const entry = {
    ...baseEntry('error', scope, ctx),
    name: scrubText(err.name || 'Error', 80),
    message: scrubText(err.message || String(err)),
    // Stack helps triage in the admin view; scrubbed + truncated like the rest.
    stack: err.stack ? scrubText(err.stack, 2000) : null,
    ...(ctx.detail ? { detail: scrubText(ctx.detail, 300) } : {}),
  };
  console.error(JSON.stringify(entry));
  ring.push(entry);
  while (ring.length > ERROR_RING_CAPACITY) ring.shift();
  return entry;
}

// Newest first. Returns copies so callers cannot mutate the ring.
export function recentErrors(limit = 50) {
  const n = Math.max(0, Math.min(Number(limit) || 50, ERROR_RING_CAPACITY));
  return ring.slice(-n).reverse().map((e) => ({ ...e }));
}

export function errorRingSize() { return ring.length; }

// Test-only reset (unit tests); not wired to any route.
export function _clearErrorRingForTests() { ring.length = 0; }
