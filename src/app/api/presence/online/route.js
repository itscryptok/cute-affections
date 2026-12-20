import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ONLINE_FRESH_MS } from '@/lib/presence-online';
import { countPresence } from '@/lib/presence-counts';
export const dynamic = 'force-dynamic';
// GET /api/presence/online — public live counts (no identities):
// { online:{total,caf,friend,guest,host}, waiting:{...}, freshSeconds,
//   updatedAt }. total = humans (Host counted separately). Anyone —
// home page, chat landing, Host script — can read who is around before
// entering chat. Freshness: heartbeat/activity within 90s.
export async function GET() {
  const cutoff = new Date(Date.now() - ONLINE_FRESH_MS);
  const participants = await db.participant.findMany({
    where: { lastSeenAt: { gt: cutoff } },
    select: { kind: true, userId: true, handle: true, role: true, state: true, wantsChat: true, lastSeenAt: true },
  }).catch(() => []);
  const userIds = [...new Set(participants.map(p => p.userId).filter(Boolean))];
  const users = userIds.length
    ? await db.user.findMany({ where: { id: { in: userIds } },
        select: { id: true, handle: true, role: true, status: true, placeholder: true } }).catch(() => [])
    : [];
  const byId = new Map(users.map(u => [u.id, u]));
  for (const p of participants) p.user = p.userId ? (byId.get(p.userId) || null) : null;
  const counts = countPresence(participants);
  return NextResponse.json({ ...counts, updatedAt: new Date().toISOString() },
    { headers: { 'Cache-Control': 'no-store' } });
}
