// Batch 5 unit tests: session token expiry/format, secret fail-closed,
// in-memory rate limiter. Run: node --test tests/batch5-units.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';

process.env.SESSION_SECRET = 'unit-test-secret-unit-test-secret-0123456789';
process.env.NODE_ENV = 'test';

const { makeToken, verifyToken, sessionSecret, SESSION_TTL_SECONDS } = await import('../src/lib/session-token.js');
const { hit, _resetMemoryBuckets, hashKey } = await import('../src/lib/rate-limit.js');

test('new token: 5 parts, verifies, carries 30d expiry + jti', () => {
  const t = makeToken('user123', 2);
  assert.equal(t.split('.').length, 5);
  const cred = verifyToken(t);
  assert.equal(cred.id, 'user123');
  assert.equal(cred.sessionVersion, 2);
  assert.ok(cred.jti);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Math.abs(cred.exp - (now + SESSION_TTL_SECONDS)) <= 2);
});

test('expired token is rejected', () => {
  const t = makeToken('user123', 0, -60); // already expired
  assert.equal(verifyToken(t), null);
});

test('tampered token is rejected', () => {
  const t = makeToken('user123', 0);
  const parts = t.split('.');
  parts[2] = String(Number(parts[2]) + 999999); // extend expiry without re-signing
  assert.equal(verifyToken(parts.join('.')), null);
  assert.equal(verifyToken(t.slice(0, -2) + 'xx'), null);
  assert.equal(verifyToken('garbage'), null);
  assert.equal(verifyToken(''), null);
  assert.equal(verifyToken(null), null);
});

test('legacy Batch 2-4 token still verifies (flagged legacy for refresh)', () => {
  const payload = 'user123.0';
  const sig = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest('hex');
  const cred = verifyToken(`${payload}.${sig}`);
  assert.equal(cred.id, 'user123');
  assert.equal(cred.legacy, true);
  assert.equal(cred.exp, null);
});

test('legacy pre-Batch-2 token still verifies at version 0', () => {
  const sig = crypto.createHmac('sha256', process.env.SESSION_SECRET).update('user123').digest('hex');
  const cred = verifyToken(`user123.${sig}`);
  assert.equal(cred.id, 'user123');
  assert.equal(cred.sessionVersion, 0);
  assert.equal(cred.legacy, true);
});

test('production without SESSION_SECRET fails closed; dev falls back', () => {
  const savedSecret = process.env.SESSION_SECRET;
  const savedEnv = process.env.NODE_ENV;
  delete process.env.SESSION_SECRET;
  process.env.NODE_ENV = 'production';
  assert.equal(sessionSecret(), null);
  assert.throws(() => makeToken('user123', 0), /SESSION_SECRET/);
  process.env.SESSION_SECRET = 'dev-secret'; // placeholder also fails closed in prod
  assert.equal(sessionSecret(), null);
  process.env.NODE_ENV = 'development';
  delete process.env.SESSION_SECRET;
  assert.equal(sessionSecret(), 'dev-secret');
  process.env.SESSION_SECRET = savedSecret;
  process.env.NODE_ENV = savedEnv;
});

test('in-memory limiter: allows up to limit, then 429-style retryAfter, recovers after window', () => {
  _resetMemoryBuckets();
  const t0 = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(hit('b', 'k', 3, 60000, t0 + i).ok, true);
  const blocked = hit('b', 'k', 3, 60000, t0 + 10);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSeconds >= 59 && blocked.retryAfterSeconds <= 60);
  // Different key unaffected; same key recovers once window passes.
  assert.equal(hit('b', 'other', 3, 60000, t0 + 10).ok, true);
  assert.equal(hit('b', 'k', 3, 60000, t0 + 60001).ok, true);
});

test('rate-limit keys are hashed, never raw identifiers', () => {
  const h = hashKey('acct:someone@example.com');
  assert.ok(!h.includes('someone'));
  assert.equal(h.length, 32);
});

test('requestCredential fails closed: invalid Bearer never falls through to cookie', async () => {
  // Live QA Dec 22 2026: forged/expired Bearer + valid ca_session cookie
  // authenticated as the cookie user. Authorization, when present, is
  // authoritative; the cookie is only for requests with no such header.
  const { readFileSync } = await import('node:fs');
  const auth = readFileSync(new URL('../src/lib/auth.js', import.meta.url), 'utf8');
  const fn = auth.slice(auth.indexOf('export async function requestCredential'),
    auth.indexOf('export async function currentUser'));
  assert.ok(fn.includes('if (auth.trim())'));
  assert.ok(fn.includes('return verifyToken('));
  assert.ok(!fn.includes('if (cred) return cred;')); // old fallthrough shape
  assert.ok(fn.includes("c.get('ca_session')")); // cookie-only callers still work
  // Tamper matrix: id swap (other user), version, expiry, jti, signature.
  const tok = makeToken('user-a', 0);
  const p = tok.split('.');
  const tamper = (i, v) => { const c = [...p]; c[i] = String(v); return c.join('.'); };
  assert.equal(verifyToken(tamper(0, 'user-b')), null);
  assert.equal(verifyToken(tamper(1, 1)), null);
  assert.equal(verifyToken(tamper(2, 1000000000)), null);
  assert.equal(verifyToken(tamper(3, '0'.repeat(24))), null);
  assert.equal(verifyToken(tamper(4, '0'.repeat(64))), null);
});
