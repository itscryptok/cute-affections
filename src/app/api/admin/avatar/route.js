import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { audit } from '@/lib/audit';
export const dynamic = 'force-dynamic';
// Avatar moderation (Batch 3): new avatars show immediately and sit in the
// admin queue as PENDING_REVIEW. Admin approves (APPROVED, stays up) or
// removes (avatar cleared, status REMOVED, initials avatar returns).
export async function POST(req) {
  const me = await currentUser().catch(() => null);
  if (!me || me.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only.' }, { status: 403 });
  const { handle, action, note } = await req.json().catch(() => ({}));
  if (!handle || !['approve', 'remove'].includes(action)) {
    return NextResponse.json({ error: 'handle and action (approve|remove) required.' }, { status: 400 });
  }
  const target = await db.user.findUnique({ where: { handle: String(handle).toLowerCase() } }).catch(() => null);
  if (!target) return NextResponse.json({ error: 'User not found.' }, { status: 404 });
  const data = action === 'remove'
    ? { avatarData: null, avatarStatus: 'REMOVED', avatarUpdatedAt: new Date() }
    : { avatarStatus: 'APPROVED', avatarUpdatedAt: new Date() };
  const u = await db.user.update({ where: { id: target.id }, data });
  await audit(me, action === 'remove' ? 'AVATAR_REMOVE' : 'AVATAR_APPROVE', 'USER', u.id,
    { targetHandle: u.handle, detail: `Avatar ${target.avatarStatus || 'NONE'} -> ${u.avatarStatus}`, note });
  return NextResponse.json({ ok: true, handle: u.handle, avatarStatus: u.avatarStatus });
}
