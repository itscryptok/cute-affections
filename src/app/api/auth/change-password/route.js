import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { currentUser, setSession, makeToken } from '@/lib/auth';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';

// POST {currentPassword, newPassword} — change password while signed in
// (Batch 5). Bumps sessionVersion, revoking every existing token
// (including other devices), then issues a fresh token for this session.
export async function POST(req) {
  const u = await currentUser().catch(() => null);
  if (!u) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const limited = checkLimits([
    { ...LIMITS.changePasswordAccount, key: `user:${u.id}` },
    { ...LIMITS.loginAttemptsIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const { currentPassword, newPassword } = await req.json().catch(() => ({}));
  if (!newPassword || String(newPassword).length < 8) {
    return NextResponse.json({ error: 'New password must be at least 8 characters.' }, { status: 400 });
  }
  if (!(await bcrypt.compare(String(currentPassword || ''), u.passwordHash))) {
    return NextResponse.json({ error: 'Current password is wrong.' }, { status: 401 });
  }
  const updated = await db.user.update({
    where: { id: u.id },
    data: {
      passwordHash: await bcrypt.hash(String(newPassword), 10),
      sessionVersion: { increment: 1 }, // revoke all existing tokens
    },
  });
  await setSession(updated.id, updated.sessionVersion || 0);
  return NextResponse.json({ ok: true, token: makeToken(updated.id, updated.sessionVersion || 0) });
}
