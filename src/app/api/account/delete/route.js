import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { currentUser, clearSession } from '@/lib/auth';
import { deleteAccount } from '@/lib/account-data';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';
import { logError } from '@/lib/monitoring';

export const dynamic = 'force-dynamic';

// POST /api/account/delete { confirmHandle, password } — immediate,
// irreversible self-service account deletion (Batch 6). Confirmation is
// typing your exact handle AND re-entering your password. Subscriptions
// are cancelled (mock Whop today), profile/posts/avatar/notifications/
// tokens are deleted, shared threads are anonymized as "Deleted user",
// all sessions are revoked, the handle is reserved against re-use and
// the email is freed. Admin accounts cannot be deleted from the app.
export async function POST(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (me.role === 'ADMIN') {
    return NextResponse.json(
      { error: 'Admin accounts cannot be deleted from the app. Transfer admin access first, then ask the platform owner to remove this account.' },
      { status: 403 },
    );
  }
  const limited = checkLimits([
    { ...LIMITS.deleteAccount, key: `user:${me.id}`, message: 'Too many deletion attempts — please wait a bit and try again.' },
    { ...LIMITS.deleteIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const { confirmHandle, password } = await req.json().catch(() => ({}));
  if (String(confirmHandle || '').trim().toLowerCase() !== me.handle) {
    return NextResponse.json(
      { error: `Type your exact handle (@${me.handle}) to confirm deletion.` },
      { status: 400 },
    );
  }
  if (!(await bcrypt.compare(String(password || ''), me.passwordHash))) {
    return NextResponse.json({ error: 'Password is wrong — account not deleted.' }, { status: 401 });
  }
  let summary;
  try {
    summary = await deleteAccount(me);
  } catch (e) {
    if (e && e.code === 'WHOP_CANCEL_FAILED') {
      return NextResponse.json({ error: e.message }, { status: 502 });
    }
    logError('account-delete', e);
    return NextResponse.json(
      { error: 'Account deletion failed — nothing was deleted. Please try again in a moment.' },
      { status: 500 },
    );
  }
  await clearSession().catch(() => {});
  return NextResponse.json({
    ok: true,
    deleted: true,
    message: 'Your account has been deleted. Your profile, posts and avatar are gone, subscriptions are cancelled, and shared threads now show as Deleted user.',
    subscriptionsCancelled: summary.subscriptionsCancelled,
    postsDeleted: summary.postsDeleted,
  });
}
