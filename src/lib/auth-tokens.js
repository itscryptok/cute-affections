// Email-verification / password-reset tokens (Batch 2, Dec 18 2026).
//
// - Raw token: 32 random bytes, base64url. Only its SHA-256 hash is stored
//   (AuthToken.tokenHash); the raw token exists solely in the emailed link.
// - Expiry: verify 24h, reset 1h. Single-use: consuming sets usedAt, and
//   issuing a new token invalidates every earlier unused one for the
//   same user+purpose.
// - Resend cooldown: 60s between issuances per user+purpose.
import crypto from 'crypto';
import { db } from './db.js';
import { sendMail } from './mailer.js';

export const PURPOSE = { VERIFY: 'VERIFY_EMAIL', RESET: 'RESET_PASSWORD' };
const TTL_MS = {
  [PURPOSE.VERIFY]: 24 * 60 * 60 * 1000,
  [PURPOSE.RESET]: 60 * 60 * 1000,
};
export const RESEND_COOLDOWN_MS = 60 * 1000;

export const hashToken = (raw) =>
  crypto.createHash('sha256').update(String(raw)).digest('hex');

// Public site origin for emailed links (the static frontend, hash routes).
// Canonical domain is https://cuteyea.com (Dec 21 2026). A stale env
// value still pointing at the old onrender static origin is normalized
// to the canonical domain so verify/reset links never go out on it;
// the API base stays on its own onrender origin.
export const CANONICAL_SITE_URL = 'https://cuteyea.com';
export function siteUrl() {
  const v = process.env.APP_URL || process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || '';
  if (/^https:\/\//.test(v)) {
    const clean = v.replace(/\/+$/, '');
    if (/^https:\/\/cute-affections(-web)?\.onrender\.com$/.test(clean)) return CANONICAL_SITE_URL;
    return clean;
  }
  if (process.env.NODE_ENV !== 'production' && /^http:\/\//.test(v)) return v.replace(/\/+$/, '');
  return CANONICAL_SITE_URL;
}

// Seconds until another token may be issued for user+purpose (0 = allowed).
export async function cooldownRemaining(userId, purpose) {
  const last = await db.authToken.findFirst({
    where: { userId, purpose },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (!last) return 0;
  const elapsed = Date.now() - new Date(last.createdAt).getTime();
  return elapsed >= RESEND_COOLDOWN_MS
    ? 0
    : Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000);
}

// Issue a token and email its link. Returns
// { sent, delivered, provider, retryAfterSeconds? } — sent=false only when
// the cooldown blocked issuance. Never returns the raw token/link.
export async function issueAuthToken(user, purpose) {
  const retryAfterSeconds = await cooldownRemaining(user.id, purpose);
  if (retryAfterSeconds > 0) return { sent: false, retryAfterSeconds };

  const raw = crypto.randomBytes(32).toString('base64url');
  // Invalidate earlier unused tokens for this purpose, then store the hash.
  await db.authToken.updateMany({
    where: { userId: user.id, purpose, usedAt: null },
    data: { usedAt: new Date() },
  });
  await db.authToken.create({
    data: {
      userId: user.id,
      purpose,
      tokenHash: hashToken(raw),
      expiresAt: new Date(Date.now() + TTL_MS[purpose]),
    },
  });

  const isVerify = purpose === PURPOSE.VERIFY;
  const link = `${siteUrl()}/#/${isVerify ? 'verify' : 'reset-password'}?token=${raw}`;
  const name = user.displayName || user.handle || 'friend';
  const subject = isVerify
    ? 'Verify your email for cuteyea'
    : 'Reset your cuteyea password';
  const text = isVerify
    ? `Hi ${name},\n\nWelcome to Cute Affections (cuteyea). Please verify your email address by opening this link (valid for 24 hours):\n\n${link}\n\nYou can keep using the app in the meantime. If you didn't create this account, you can ignore this email.\n\nSpontaneous chats. Platonic companions.`
    : `Hi ${name},\n\nWe received a request to reset your cuteyea password. Open this link to choose a new password (valid for 1 hour, single use):\n\n${link}\n\nIf you didn't ask for this, you can ignore this email — your password stays unchanged.`;
  const html = `<p>Hi ${name},</p><p>${isVerify
    ? 'Welcome to Cute Affections (cuteyea). Please verify your email address (link valid for 24 hours). You can keep using the app in the meantime.'
    : 'We received a request to reset your cuteyea password (link valid for 1 hour, single use). If you didn\'t ask for this, ignore this email — your password stays unchanged.'}</p><p><a href="${link}">${isVerify ? 'Verify my email' : 'Reset my password'}</a></p><p style="color:#5a5780;font-size:13px">Or paste this link into your browser:<br>${link}</p>`;
  const mail = await sendMail({ to: user.email, subject, text, html });
  return { sent: true, delivered: mail.delivered, provider: mail.provider };
}

// Validate + consume a raw token. Returns the userId, or null when the
// token is unknown, already used, or expired (callers answer generically).
export async function consumeAuthToken(raw, purpose) {
  if (!raw || typeof raw !== 'string' || raw.length < 20 || raw.length > 200) return null;
  const row = await db.authToken.findUnique({ where: { tokenHash: hashToken(raw) } });
  if (!row || row.purpose !== purpose) return null;
  if (row.usedAt || new Date(row.expiresAt).getTime() < Date.now()) return null;
  // Atomic single-use claim: only one concurrent request can win.
  const claimed = await db.authToken.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count !== 1) return null;
  return row.userId;
}
