import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { clearSession } from '@/lib/auth';
import { consumeAuthToken, PURPOSE } from '@/lib/auth-tokens';

// POST {token, password} — consume a reset token, set the new password,
// and revoke every existing session (sessionVersion bump). Completing a
// reset also proves email ownership, so the email becomes verified.
export async function POST(req) {
  const { token, password } = await req.json().catch(() => ({}));
  if (!password || String(password).length < 8) {
    return NextResponse.json({ error: 'Password must be at least 8 characters.' }, { status: 400 });
  }
  const userId = await consumeAuthToken(token, PURPOSE.RESET);
  if (!userId) {
    return NextResponse.json(
      { error: 'This reset link is invalid or has expired. Request a new one from "Forgot your password?" on the login page.' },
      { status: 400 },
    );
  }
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u || u.status === 'BANNED') {
    return NextResponse.json({ error: 'This reset link is invalid or has expired.' }, { status: 400 });
  }
  await db.user.update({
    where: { id: userId },
    data: {
      passwordHash: await bcrypt.hash(String(password), 10),
      sessionVersion: { increment: 1 },
      emailVerifiedAt: u.emailVerifiedAt || new Date(),
    },
  });
  // Any other outstanding reset tokens die with the password change.
  await db.authToken.updateMany({
    where: { userId, purpose: PURPOSE.RESET, usedAt: null },
    data: { usedAt: new Date() },
  });
  await clearSession();
  return NextResponse.json({ ok: true });
}
