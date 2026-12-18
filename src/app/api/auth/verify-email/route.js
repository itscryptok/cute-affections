import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { consumeAuthToken, PURPOSE } from '@/lib/auth-tokens';

// POST {token} — consume a verification token from the emailed link.
// Soft gate: verification is never required to use the app.
export async function POST(req) {
  const { token } = await req.json().catch(() => ({}));
  const userId = await consumeAuthToken(token, PURPOSE.VERIFY);
  if (!userId) {
    return NextResponse.json(
      { error: 'This verification link is invalid or has expired. Log in and tap "Resend" on the verify banner to get a new one.' },
      { status: 400 },
    );
  }
  await db.user.updateMany({
    where: { id: userId, emailVerifiedAt: null },
    data: { emailVerifiedAt: new Date() },
  });
  return NextResponse.json({ ok: true, emailVerified: true });
}
