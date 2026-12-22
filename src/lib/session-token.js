// Pure session-token logic (Batch 5): secret handling, signing, expiry.
// Kept free of next/headers and DB imports so it is unit-testable in plain
// Node (tests/batch5-units.test.mjs). src/lib/auth.js builds the
// request/cookie/DB behaviour on top of this.
import crypto from 'crypto';
import { logError } from './monitoring.js';

// Session secret (Batch 5 hardening): SESSION_SECRET from env only in
// production. A missing secret (or the old hardcoded 'dev-secret') fails
// CLOSED in production — tokens cannot be signed or verified — instead of
// silently falling back to a guessable value. The dev fallback exists only
// when NODE_ENV != production (local development). The secret value itself
// is never logged; only its absence/weakness is reported, by name.
let warnedWeakSecret = false;
export function sessionSecret() {
  const s = process.env.SESSION_SECRET || '';
  if (s && s !== 'dev-secret') {
    if (s.length < 32 && !warnedWeakSecret) {
      warnedWeakSecret = true;
      console.warn('[auth] SESSION_SECRET is set but short (<32 chars); rotate to a long random value.');
    }
    return s;
  }
  if (process.env.NODE_ENV === 'production') {
    logError('auth.session-secret', new Error('SESSION_SECRET is missing (or the dev placeholder) in production; refusing to sign/verify session tokens.'));
    return null; // fail closed
  }
  return 'dev-secret'; // local dev only
}
const sign = (v) => {
  const secret = sessionSecret();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(v).digest('hex');
};

// Session tokens (Batch 5): expiring, individually revocable.
// Format: <userId>.<sessionVersion>.<expUnixSeconds>.<jti>.<hmac(payload)>.
// - Expiry: 30 days from issue. Active sessions are refreshed (a fresh token
//   is returned by /api/me and the presence heartbeat once the current one
//   is >24h old), so an active user is never logged out mid-use, while an
//   idle/stolen token dies within 30 days.
// - Revoke one: logout denylists the token's jti hash (RevokedToken table).
// - Revoke all: bumping User.sessionVersion (password change/reset, ban)
//   invalidates every token issued before it.
// Legacy tokens are still accepted so existing logins survive the deploy:
//   <userId>.<sessionVersion>.<hmac>  (Batch 2-4)
//   <userId>.<hmac(userId)>           (pre-Batch-2, only while version is 0)
// They carry no expiry/jti, so the first /api/me or heartbeat after this
// deploy refreshes them into the new format; logout denylists a hash of the
// whole legacy token. The same signed value is used as the ca_session
// cookie and as the Bearer token for the static frontend (cross-origin).
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
export const REFRESH_AFTER_SECONDS = 60 * 60 * 24; // refresh once token is >24h old

export function makeToken(userId, sessionVersion = 0, ttlSeconds = SESSION_TTL_SECONDS) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const jti = crypto.randomBytes(12).toString('hex');
  const payload = `${userId}.${sessionVersion}.${exp}.${jti}`;
  const sig = sign(payload);
  if (!sig) throw new Error('SESSION_SECRET is not configured.');
  return `${payload}.${sig}`;
}
function timingEq(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
// Returns { id, sessionVersion, exp|null, jti|null, raw } or null.
// Expired tokens are rejected here (exp in the past -> null -> 401 upstream).
export function verifyToken(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.split('.');
  if (parts.length === 5) {
    const [id, version, exp, jti, sig] = parts;
    if (!id || !/^\d+$/.test(version) || !/^\d+$/.test(exp) || !jti || !sig) return null;
    const expected = sign(`${id}.${version}.${exp}.${jti}`);
    if (!expected || !timingEq(sig, expected)) return null;
    if (Number(exp) <= Math.floor(Date.now() / 1000)) return null; // expired
    return { id, sessionVersion: Number(version), exp: Number(exp), jti, raw };
  }
  if (parts.length === 3) {
    const [id, version, sig] = parts;
    if (!id || !/^\d+$/.test(version) || !sig) return null;
    const expected = sign(`${id}.${version}`);
    if (!expected || !timingEq(sig, expected)) return null;
    return { id, sessionVersion: Number(version), exp: null, jti: null, raw, legacy: true };
  }
  if (parts.length === 2) {
    const [id, sig] = parts;
    if (!id || !sig) return null;
    const expected = sign(id);
    if (!expected || !timingEq(sig, expected)) return null;
    return { id, sessionVersion: 0, exp: null, jti: null, raw, legacy: true };
  }
  return null;
}
// Denylist key: hash of the jti for new tokens, hash of the whole token for
// legacy ones. The raw token/jti is never stored.
export const revocationHash = (cred) =>
  crypto.createHash('sha256').update(cred.jti ? `jti:${cred.jti}` : `tok:${cred.raw}`).digest('hex');

