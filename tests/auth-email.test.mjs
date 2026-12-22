// Batch 2 unit tests: mailer provider selection + token hashing/link origin.
// Run: node --test tests/auth-email.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';

process.env.NODE_ENV = 'production';
delete process.env.RESEND_API_KEY;
delete process.env.SMTP_HOST;
delete process.env.APP_URL;
delete process.env.SITE_URL;
delete process.env.NEXT_PUBLIC_SITE_URL;

const { mailerProvider, sendMail } = await import('../src/lib/mailer.js');
const { hashToken, siteUrl, PURPOSE, RESEND_COOLDOWN_MS } = await import('../src/lib/auth-tokens.js');

test('no provider configured -> none, sendMail logs only and does not throw', async () => {
  assert.equal(mailerProvider(), 'none');
  const r = await sendMail({ to: 'a@b.c', subject: 's', text: 'link https://example.com/#/verify?token=x' });
  assert.deepEqual(r, { delivered: false, provider: 'none' });
});

test('RESEND_API_KEY selects resend; SMTP_HOST selects smtp', () => {
  process.env.SMTP_HOST = 'smtp.example.com';
  assert.equal(mailerProvider(), 'smtp');
  process.env.RESEND_API_KEY = 're_test';
  assert.equal(mailerProvider(), 'resend');
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
});

test('hashToken is sha256 hex, never the raw token', () => {
  const raw = crypto.randomBytes(32).toString('base64url');
  assert.equal(hashToken(raw), crypto.createHash('sha256').update(raw).digest('hex'));
  assert.notEqual(hashToken(raw), raw);
  assert.match(hashToken(raw), /^[0-9a-f]{64}$/);
});

test('siteUrl falls back to canonical cuteyea.com in production', () => {
  assert.equal(siteUrl(), 'https://cuteyea.com');
  process.env.NEXT_PUBLIC_SITE_URL = 'http://localhost:3000';
  assert.equal(siteUrl(), 'https://cuteyea.com');
  process.env.APP_URL = 'https://cute-affections.onrender.com';
  assert.equal(siteUrl(), 'https://cuteyea.com'); // stale onrender env normalized
  delete process.env.APP_URL;
  process.env.APP_URL = 'https://cuteyea.example/';
  assert.equal(siteUrl(), 'https://cuteyea.example');
  delete process.env.APP_URL;
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

test('purposes + cooldown constants', () => {
  assert.equal(PURPOSE.VERIFY, 'VERIFY_EMAIL');
  assert.equal(PURPOSE.RESET, 'RESET_PASSWORD');
  assert.equal(RESEND_COOLDOWN_MS, 60000);
});
