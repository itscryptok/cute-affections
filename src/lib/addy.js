// /addy admin gate (Dec 20 2026): a standalone password-protected admin
// page at cuteyea.com/addy, separate from any user account.
//
// Security model:
// - First visit: no password set yet -> setup screen. Setup requires a
//   one-time setup key whose SHA-256 hash lives in the ADDY_SETUP_KEY_HASH
//   env var (set on the API service; the key itself was handed to the
//   owner once). A random visitor cannot claim the admin page.
// - The chosen password is stored ONLY as a bcrypt hash in the AdminGate
//   table (created lazily, idempotent DDL — shared emus-db, no new DB).
//   Once set, setup is permanently disabled; the setup key is dead.
// - Login issues a signed, expiring (12h) session token (HMAC with the
//   same SESSION_SECRET as user sessions, distinct payload prefix).
//   Changing the password bumps sessionVersion, revoking all sessions.
// - Login/setup attempts are DB-rate-limited per IP (lockout), so the
//   free-tier API restarting does not reset the counter.
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { db } from './db';
import { sessionSecret } from './session-token';
import { dbCount, dbRecord, clientIp } from './rate-limit';

export const ADDY_SESSION_TTL = 60 * 60 * 12; // 12 hours
const GATE_ID = 'addy';

let tableReady = null;
export function ensureGateTable() {
  if (!tableReady) {
    tableReady = db.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS "AdminGate" (
        "id" TEXT NOT NULL,
        "passwordHash" TEXT,
        "sessionVersion" INTEGER NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "AdminGate_pkey" PRIMARY KEY ("id"))`,
    ).catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

export async function getGate() {
  await ensureGateTable();
  const rows = await db.$queryRawUnsafe(
    'SELECT "id","passwordHash","sessionVersion" FROM "AdminGate" WHERE "id" = $1', GATE_ID);
  return rows[0] || null;
}

export async function setGatePassword(passwordHash) {
  await ensureGateTable();
  await db.$executeRawUnsafe(
    `INSERT INTO "AdminGate" ("id","passwordHash","sessionVersion","updatedAt")
     VALUES ($1,$2,0,CURRENT_TIMESTAMP)
     ON CONFLICT ("id") DO UPDATE
       SET "passwordHash" = EXCLUDED."passwordHash",
           "sessionVersion" = "AdminGate"."sessionVersion" + 1,
           "updatedAt" = CURRENT_TIMESTAMP`,
    GATE_ID, passwordHash);
  return getGate();
}

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
function timingEq(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// One-time setup key check against the env-stored hash. Accepts the key
// with or without dashes/spaces, any case.
export function setupKeyOk(key) {
  const expected = (process.env.ADDY_SETUP_KEY_HASH || '').trim().toLowerCase();
  if (!expected || !key) return false;
  const normalized = String(key).replace(/[\s-]/g, '').toUpperCase();
  return timingEq(sha256(normalized), expected);
}

export function passwordProblem(pw) {
  const p = String(pw || '');
  if (p.length < 10) return 'Use at least 10 characters.';
  if (!/[a-zA-Z]/.test(p) || !/[0-9]/.test(p)) return 'Mix letters and numbers.';
  return null;
}

export const hashPassword = (pw) => bcrypt.hash(String(pw), 12);
export const checkPassword = (pw, hash) => bcrypt.compare(String(pw || ''), hash || '');

/* ---------- session token: addy.<version>.<exp>.<jti>.<hmac> ---------- */
function sign(payload) {
  const secret = sessionSecret();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}
export function makeAddyToken(sessionVersion = 0) {
  const exp = Math.floor(Date.now() / 1000) + ADDY_SESSION_TTL;
  const jti = crypto.randomBytes(12).toString('hex');
  const payload = `addy.${sessionVersion}.${exp}.${jti}`;
  const sig = sign(payload);
  if (!sig) throw new Error('SESSION_SECRET is not configured.');
  return `${payload}.${sig}`;
}
export function verifyAddyToken(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.split('.');
  if (parts.length !== 5 || parts[0] !== 'addy') return null;
  const [, version, exp, jti, sig] = parts;
  if (!/^\d+$/.test(version) || !/^\d+$/.test(exp) || !jti || !sig) return null;
  const expected = sign(`addy.${version}.${exp}.${jti}`);
  if (!expected || !timingEq(sig, expected)) return null;
  if (Number(exp) <= Math.floor(Date.now() / 1000)) return null;
  return { sessionVersion: Number(version), exp: Number(exp) };
}

// Authenticated /addy session for this request, or null. Token travels as
// `x-addy-token` header (kept out of the normal Authorization slot so a
// user session and an admin session never mix).
export async function addySession(req) {
  const raw = req.headers.get('x-addy-token') || '';
  const cred = verifyAddyToken(raw.trim());
  if (!cred) return null;
  const gate = await getGate().catch(() => null);
  if (!gate || !gate.passwordHash) return null;
  if ((gate.sessionVersion || 0) !== cred.sessionVersion) return null;
  return { gate, exp: cred.exp };
}

/* ---------- lockout: 8 failures / 15 min per IP (DB-backed) ---------- */
const FAIL_LIMIT = 8;
const FAIL_WINDOW = 15 * 60 * 1000;
export async function addyLockedOut(req) {
  const n = await dbCount('addy-fail', clientIp(req), FAIL_WINDOW);
  return n >= FAIL_LIMIT;
}
export async function addyRecordFailure(req) {
  await dbRecord('addy-fail', clientIp(req));
}

// Audit identity for /addy actions (AdminAuditLog needs id+handle).
export const ADDY_ADMIN = { id: 'addy', handle: 'addy-admin' };
