import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { issueAuthToken, PURPOSE } from '@/lib/auth-tokens';
import { clientIp, dbHit, rateLimited, LIMITS } from '@/lib/rate-limit';

// POST — resend the verification email to the signed-in user (banner button).
export async function POST(req) {
  const u = await currentUser().catch(() => null);
  if (!u) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  // Rate limiting (Batch 5, DB-backed) on top of the 60s issuance cooldown.
  const acctRetry = await dbHit(LIMITS.resendAccount.bucket, `user:${u.id}`, LIMITS.resendAccount.limit, LIMITS.resendAccount.windowMs);
  if (acctRetry) return rateLimited(acctRetry, 'Too many verification emails requested — please try again later.');
  const ipRetry = await dbHit(LIMITS.resendIp.bucket, `ip:${clientIp(req)}`, LIMITS.resendIp.limit, LIMITS.resendIp.windowMs);
  if (ipRetry) return rateLimited(ipRetry, 'Too many verification emails requested — please try again later.');
  if (u.emailVerifiedAt) return NextResponse.json({ ok: true, alreadyVerified: true });
  const r = await issueAuthToken(u, PURPOSE.VERIFY);
  if (!r.sent) {
    return NextResponse.json(
      { error: `Please wait ${r.retryAfterSeconds}s before requesting another verification email.`, retryAfterSeconds: r.retryAfterSeconds },
      { status: 429 },
    );
  }
  return NextResponse.json({ ok: true, emailVerificationSent: r.delivered });
}
