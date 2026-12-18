import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { issueAuthToken, PURPOSE } from '@/lib/auth-tokens';

// POST — resend the verification email to the signed-in user (banner button).
export async function POST() {
  const u = await currentUser().catch(() => null);
  if (!u) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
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
