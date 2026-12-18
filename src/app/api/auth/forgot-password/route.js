import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { issueAuthToken, PURPOSE } from '@/lib/auth-tokens';
import { clientIp, dbHit, rateLimited, LIMITS } from '@/lib/rate-limit';
import { logError } from '@/lib/monitoring';

// POST {email} — always the same generic response, whether or not the
// account exists (no account enumeration, no cooldown leak).
const GENERIC = {
  ok: true,
  message: 'If an account exists for that email, a password reset link is on its way. Check your inbox (and spam folder).',
};

export async function POST(req) {
  const { email } = await req.json().catch(() => ({}));
  // Rate limiting (Batch 5, DB-backed) on top of the 60s issuance cooldown.
  const ipRetry = await dbHit(LIMITS.forgotIp.bucket, `ip:${clientIp(req)}`, LIMITS.forgotIp.limit, LIMITS.forgotIp.windowMs);
  if (ipRetry) return rateLimited(ipRetry, 'Too many password-reset requests — please try again later.');
  const addrKey = String(email || '').trim().toLowerCase();
  if (addrKey) {
    const emailRetry = await dbHit(LIMITS.forgotEmail.bucket, `email:${addrKey}`, LIMITS.forgotEmail.limit, LIMITS.forgotEmail.windowMs);
    if (emailRetry) return rateLimited(emailRetry, 'Too many password-reset requests — please try again later.');
  }
  try {
    const addr = String(email || '').trim().toLowerCase();
    if (addr) {
      const u = await db.user.findUnique({ where: { email: addr } });
      if (u && u.status !== 'BANNED') {
        // Cooldown silently skips issuance; response stays generic.
        await issueAuthToken(u, PURPOSE.RESET);
      }
    }
  } catch (err) {
    logError('forgot-password', err);
  }
  return NextResponse.json(GENERIC);
}
