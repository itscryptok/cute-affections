import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ONLINE_FRESH_MS } from '@/lib/presence-online';
import { countPresence } from '@/lib/presence-counts';
import { currentUser } from '@/lib/auth';
import { existingAnon } from '@/lib/random';
export const dynamic = 'force-dynamic';
// GET /api/presence/online — live counts of OTHER people (no identities):
// { online:{total,caf,friend,guest,host}, waiting:{...}, freshSeconds,
//   updatedAt }. total = humans (Host counted separately). The requesting
// person is excluded via their Authorization token (logged-in) or
// x-anon-token (Guest) — never count yourself to yourself (owner Dec 20).
// The static client already sends both headers on every api() call.
// Freshness: heartbeat/activity within 90s. Read-only: this endpoint
// creates no session and touches no lastSeenAt.
export async function GET() {
  const cutoff = new Date(Date.now() - ONLINE_FRESH_MS);
  const [participants, user, anon] = await Promise.all([
    db.participant.findMany({
      where: { lastSeenAt: { gt: cutoff } },
      select: { kind: true, userId: true, anonId: true, handle: true, role: true, state: true, wantsChat: true, lastSeenAt: true },
    }).catch(() => []),
    currentUser().catch(() => null),
    existingAnon().catch(() => null),
  ]);
  const userIds = [...new Set(participants.map(p => p.userId).filter(Boolean))];
  const users = userIds.length
    ? await db.user.findMany({ where: { id: { in: userIds } },
        select: { id: true, handle: true, role: true, status: true, placeholder: true } }).catch(() => [])
    : [];
  const byId = new Map(users.map(u => [u.id, u]));
  for (const p of participants) p.user = p.userId ? (byId.get(p.userId) || null) : null;
  const self = { userId: user?.id || null, anonId: anon?.id || null };
  const counts = countPresence(participants, Date.now(), self);
  return NextResponse.json({ ...counts, updatedAt: new Date().toISOString() },
    { headers: { 'Cache-Control': 'no-store' } });
}
