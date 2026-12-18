import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { badgeCounts } from '@/lib/notify';
import { processDueCheckins } from '@/lib/checkins';

export const dynamic = 'force-dynamic';

// In-app notifications (Batch 4): list + badge counts. Polling only — no
// push, and no email until the Batch 2 mail provider is configured by the
// owner. Listing also processes due scheduled check-ins (no cron at $0),
// so a due surprise lands before the list is read.
export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  await processDueCheckins();
  const [rows, counts] = await Promise.all([
    db.notification.findMany({
      where: { userId: me.id }, orderBy: { createdAt: 'desc' }, take: 50,
    }).catch(() => []),
    badgeCounts(me.id),
  ]);
  return NextResponse.json({
    notifications: rows.map((n) => ({
      id: n.id, type: n.type, title: n.title, body: n.body,
      actorHandle: n.actorHandle, link: n.link,
      read: !!n.readAt, readAt: n.readAt, createdAt: n.createdAt,
    })),
    ...counts,
    checkinsOptIn: me.checkinsOptIn !== false,
  });
}

// Mark one ({action:'read', id}) or all ({action:'read-all'}) read.
export async function POST(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const { action, id } = await req.json().catch(() => ({}));
  if (action === 'read-all') {
    await db.notification.updateMany({
      where: { userId: me.id, readAt: null }, data: { readAt: new Date() },
    }).catch(() => {});
  } else if (action === 'read' && id) {
    // Scoped to own rows: someone else's id simply matches nothing.
    await db.notification.updateMany({
      where: { id: String(id), userId: me.id, readAt: null }, data: { readAt: new Date() },
    }).catch(() => {});
  } else {
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  }
  return NextResponse.json({ ok: true, ...(await badgeCounts(me.id)) });
}
