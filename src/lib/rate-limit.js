// Rate limiting (Batch 5).
//
// Two layers, chosen per bucket:
// - DB-backed (RateLimitEvent table) for auth-critical, low-volume buckets:
//   signup, login failures (lockout), forgot-password, resend-verification.
//   These survive API restarts/redeploys, which matters because the free
//   Render instance restarts often — an in-memory-only login lockout would
//   reset every wake.
// - In-memory sliding window for high-volume buckets: random-chat
//   start/messages, posts, DMs, tips, subscribe attempts, reports. Writing
//   a DB row per chat message would be wasteful at $0.
// LIMITATION: the free API is a SINGLE instance, so in-memory state is
// authoritative today. If the API ever scales to >1 instance, in-memory
// buckets become per-instance (effective limit x instances) and should move
// to the DB table or Redis. DB-backed buckets are already instance-safe.
//
// Keys are hashed (SHA-256) before storage/memory so raw IPs and emails are
// never kept in the rate-limit tables. Limits are deliberately generous —
// they stop bursts/abuse, not normal use. Every rejection is a friendly 429
// with `retryAfter` (seconds) in the body and a Retry-After header.
import crypto from 'crypto';
import { db } from './db.js';

export const hashKey = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 32);

// Client IP behind Render's proxy: first x-forwarded-for hop.
export function clientIp(req) {
  const h = req?.headers;
  const fwd = h?.get?.('x-forwarded-for') || '';
  return fwd.split(',')[0].trim() || h?.get?.('x-real-ip') || 'local';
}

export function rateLimited(retryAfterSeconds, message) {
  const retryAfter = Math.max(1, Math.ceil(retryAfterSeconds || 60));
  return new Response(
    JSON.stringify({
      error: message || `Too many requests — please wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} and try again.`,
      retryAfter,
      retryAfterSeconds: retryAfter,
    }),
    { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) } },
  );
}

/* ---------- in-memory sliding window ---------- */
const buckets = new Map(); // `${bucket}:${keyHash}` -> number[] timestamps (ms)
let lastSweep = 0;
function sweep(now) {
  if (now - lastSweep < 60000) return;
  lastSweep = now;
  for (const [k, arr] of buckets) {
    if (!arr.length || now - arr[arr.length - 1] > 3600000) buckets.delete(k);
  }
}
// Record one hit; returns { ok, retryAfterSeconds, remaining }.
// ok=false when this hit exceeds `limit` within `windowMs` (the hit is NOT
// recorded in that case, so retryAfter counts down to the oldest hit aging
// out rather than being pushed back by repeated attempts).
export function hit(bucket, key, limit, windowMs, now = Date.now()) {
  sweep(now);
  const k = `${bucket}:${hashKey(key)}`;
  const arr = (buckets.get(k) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    buckets.set(k, arr);
    return { ok: false, retryAfterSeconds: Math.ceil((arr[0] + windowMs - now) / 1000), remaining: 0 };
  }
  arr.push(now);
  buckets.set(k, arr);
  return { ok: true, retryAfterSeconds: 0, remaining: limit - arr.length };
}
// Check several in-memory limits at once; returns a 429 response or null.
// checks: [{ bucket, key, limit, windowMs, message? }]
export function checkLimits(checks) {
  for (const c of checks) {
    const r = hit(c.bucket, c.key, c.limit, c.windowMs);
    if (!r.ok) return rateLimited(r.retryAfterSeconds, c.message);
  }
  return null;
}
export function _resetMemoryBuckets() { buckets.clear(); } // tests only

/* ---------- DB-backed window ---------- */
// Count events for bucket+key inside the window. Fails OPEN on DB error
// (returns 0 / no lockout) so a DB hiccup never locks everyone out of auth;
// the in-memory layer still applies where configured.
export async function dbCount(bucket, key, windowMs) {
  try {
    return await db.rateLimitEvent.count({
      where: { bucket, key: hashKey(key), createdAt: { gt: new Date(Date.now() - windowMs) } },
    });
  } catch { return 0; }
}
export async function dbRecord(bucket, key) {
  try {
    await db.rateLimitEvent.create({ data: { bucket, key: hashKey(key) } });
    // Opportunistic prune (indexed on createdAt), ~1 in 50 writes.
    if (Math.random() < 0.02) {
      db.rateLimitEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 86400000) } } }).catch(() => {});
    }
  } catch { /* fail open — see dbCount */ }
}
// DB-backed hit: if already at/over limit in window, return retryAfter
// seconds (>0) WITHOUT recording; else record and return 0.
export async function dbHit(bucket, key, limit, windowMs) {
  try {
    const since = new Date(Date.now() - windowMs);
    const events = await db.rateLimitEvent.findMany({
      where: { bucket, key: hashKey(key), createdAt: { gt: since } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
      take: limit,
    });
    if (events.length >= limit) {
      const oldest = new Date(events[0].createdAt).getTime();
      return Math.max(1, Math.ceil((oldest + windowMs - Date.now()) / 1000));
    }
    await dbRecord(bucket, key);
    return 0;
  } catch { return 0; } // fail open
}

/* ---------- login lockout (DB-backed, escalating) ---------- */
// Failures are recorded per account and per IP. Lockout rules:
// - 5 failures for the account (or account+IP pair) in 15 min -> locked
//   until the oldest of those failures ages out (<=15 min).
// - 10 failures for the account in 1 hour -> locked until enough age out
//   (escalation for persistent guessing).
// - 20 failures from one IP in 15 min -> IP locked (credential stuffing).
// A successful login clears the account's failure history.
export const LOGIN_LOCK = { pairLimit: 5, pairWindowMs: 15 * 60000, acctLimit: 10, acctWindowMs: 60 * 60000, ipLimit: 20, ipWindowMs: 15 * 60000 };
async function lockRetryAfter(bucket, key, limit, windowMs) {
  try {
    const events = await db.rateLimitEvent.findMany({
      where: { bucket, key: hashKey(key), createdAt: { gt: new Date(Date.now() - windowMs) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
      take: limit,
    });
    if (events.length < limit) return 0;
    const oldestOfLimit = new Date(events[limit - 1].createdAt).getTime();
    return Math.max(1, Math.ceil((oldestOfLimit + windowMs - Date.now()) / 1000));
  } catch { return 0; } // fail open
}
export async function loginLockoutRetryAfter(email, ip) {
  const acct = `acct:${String(email || '').toLowerCase()}`;
  const [pair, account, ipLock] = await Promise.all([
    lockRetryAfter('login-fail-pair', `${acct}|${ip}`, LOGIN_LOCK.pairLimit, LOGIN_LOCK.pairWindowMs),
    lockRetryAfter('login-fail', acct, LOGIN_LOCK.acctLimit, LOGIN_LOCK.acctWindowMs),
    lockRetryAfter('login-fail-ip', `ip:${ip}`, LOGIN_LOCK.ipLimit, LOGIN_LOCK.ipWindowMs),
  ]);
  return Math.max(pair, account, ipLock);
}
export async function recordLoginFailure(email, ip) {
  const acct = `acct:${String(email || '').toLowerCase()}`;
  await Promise.all([
    dbRecord('login-fail-pair', `${acct}|${ip}`),
    dbRecord('login-fail', acct),
    dbRecord('login-fail-ip', `ip:${ip}`),
  ]);
}
export async function clearLoginFailures(email, ip) {
  const acct = `acct:${String(email || '').toLowerCase()}`;
  try {
    await db.rateLimitEvent.deleteMany({
      where: {
        OR: [
          { bucket: 'login-fail-pair', key: hashKey(`${acct}|${ip}`) },
          { bucket: 'login-fail', key: hashKey(acct) },
        ],
      },
    });
  } catch { /* non-fatal */ }
}

/* ---------- bucket presets (generous; abuse-only) ---------- */
const MIN = 60000, HOUR = 3600000;
export const LIMITS = {
  signupIp: { bucket: 'signup-ip', limit: 20, windowMs: HOUR },
  signupEmail: { bucket: 'signup-email', limit: 5, windowMs: HOUR },
  loginAttemptsIp: { bucket: 'login-attempts-ip', limit: 60, windowMs: 15 * MIN },
  forgotIp: { bucket: 'forgot-ip', limit: 10, windowMs: HOUR },
  forgotEmail: { bucket: 'forgot-email', limit: 5, windowMs: HOUR },
  resendAccount: { bucket: 'resend-account', limit: 5, windowMs: HOUR },
  resendIp: { bucket: 'resend-ip', limit: 20, windowMs: HOUR },
  randomStartIp: { bucket: 'random-start-ip', limit: 120, windowMs: HOUR },
  randomStartActor: { bucket: 'random-start-actor', limit: 60, windowMs: HOUR },
  randomMsgActor: { bucket: 'random-msg-actor', limit: 90, windowMs: MIN },
  randomMsgIp: { bucket: 'random-msg-ip', limit: 180, windowMs: MIN },
  postAccount: { bucket: 'post-account', limit: 30, windowMs: HOUR },
  postIp: { bucket: 'post-ip', limit: 60, windowMs: HOUR },
  dmAccount: { bucket: 'dm-account', limit: 60, windowMs: 10 * MIN },
  dmIp: { bucket: 'dm-ip', limit: 120, windowMs: 10 * MIN },
  tipActor: { bucket: 'tip-actor', limit: 20, windowMs: HOUR },
  tipIp: { bucket: 'tip-ip', limit: 30, windowMs: HOUR },
  subscribeAccount: { bucket: 'subscribe-account', limit: 30, windowMs: HOUR },
  subscribeIp: { bucket: 'subscribe-ip', limit: 60, windowMs: HOUR },
  reportAccount: { bucket: 'report-account', limit: 30, windowMs: HOUR },
  changePasswordAccount: { bucket: 'change-password-account', limit: 10, windowMs: HOUR },
  exportAccount: { bucket: 'export-account', limit: 10, windowMs: HOUR },
  exportIp: { bucket: 'export-ip', limit: 30, windowMs: HOUR },
  deleteAccount: { bucket: 'delete-account', limit: 10, windowMs: HOUR },
  deleteIp: { bucket: 'delete-ip', limit: 30, windowMs: HOUR },
  contactIp: { bucket: 'contact-ip', limit: 10, windowMs: HOUR },
  contactEmail: { bucket: 'contact-email', limit: 5, windowMs: HOUR },
};
