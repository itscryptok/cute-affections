import { NextResponse } from 'next/server';
import { headers, cookies } from 'next/headers';
import { db } from '@/lib/db';
import { ONLINE_FRESH_MS } from '@/lib/presence-online';
import { countPresence } from '@/lib/presence-counts';
import { requestCredential } from '@/lib/auth';
import { existingAnon } from '@/lib/random';
export const dynamic = 'force-dynamic';
// GET /api/presence/online — live counts of OTHER people (no identities):
// { online:{total,caf,friend,guest,host}, waiting:{...}, activeChats, freshSeconds,
//   updatedAt }. total = humans (Host counted separately). The requesting
// person is excluded via their Authorization token (logged-in) or
// x-anon-token (Guest) — never count yourself to yourself (owner Dec 20).
// The static client already sends both headers on every api() call.
// Freshness: heartbeat/activity within 90s. Read-only: this endpoint
// creates no session and touches no lastSeenAt.
//
// P0 perf (Dec 21 2026): uncached, 100 concurrent reads queued ~200 DB
// queries on the small Prisma pool (p50 3.65s). Now the participant/user
// snapshot is cached in-process for 2.5s with singleflight coalescing —
// a concurrent burst shares ONE pair of queries — and self-exclusion is
// applied per-request on the cached rows. Self identity costs no DB hit
// for logged-in users (verified token credential only; no auth is granted
// here, it only excludes yourself) and one cached lookup for Guests.
// Counts can lag reality by up to ~2.5s, far inside the 90s window.
const CACHE_MS = 2500;
let snapshot = null; // { at, participants }
let inflight = null;

// One-time lazy index (same idempotent-DDL pattern as activity/addy):
// Participant.lastSeenAt had no usable index for the freshness scan.
// Created once per process; failure is ignored (cache still protects).
let indexReady = null;
function ensurePresenceIndex() {
  if (!indexReady) {
    indexReady = db.$executeRawUnsafe(
      'CREATE INDEX IF NOT EXISTS "Participant_lastSeenAt_idx" ON "Participant" ("lastSeenAt")'
    ).catch(() => null);
  }
  return indexReady;
}

async function loadSnapshot() {
  await ensurePresenceIndex();
  const cutoff = new Date(Date.now() - ONLINE_FRESH_MS);
  const participants = await db.participant.findMany({
    where: { lastSeenAt: { gt: cutoff } },
    select: { kind: true, userId: true, anonId: true, handle: true, role: true, state: true, wantsChat: true, lastSeenAt: true, currentChatId: true },
  }).catch(() => []);
  const userIds = [...new Set(participants.map(p => p.userId).filter(Boolean))];
  const users = userIds.length
    ? await db.user.findMany({ where: { id: { in: userIds } },
        select: { id: true, handle: true, role: true, status: true, placeholder: true } }).catch(() => [])
    : [];
  const byId = new Map(users.map(u => [u.id, u]));
  for (const p of participants) p.user = p.userId ? (byId.get(p.userId) || null) : null;
  return participants;
}

async function getParticipants() {
  const now = Date.now();
  if (snapshot && now - snapshot.at < CACHE_MS) return { participants: snapshot.participants, cache: 'hit' };
  if (!inflight) {
    inflight = loadSnapshot()
      .then((participants) => { snapshot = { at: Date.now(), participants }; return participants; })
      .catch(() => snapshot?.participants || [])
      .finally(() => { inflight = null; });
  }
  // Stale-while-revalidate: if we have any snapshot, serve it immediately
  // while the refresh runs; only a cold process waits for the queries.
  return snapshot
    ? { participants: snapshot.participants, cache: 'stale' }
    : { participants: await inflight, cache: 'miss' };
}

// Guest self-exclusion without a DB hit per poll: cache raw anon token ->
// anonId for 60s (in-process only, never logged, bounded). A miss falls
// back to the existing read-only lookup.
const anonCache = new Map(); // token -> { anonId, at }
async function selfAnonId() {
  let raw = null;
  try {
    const h = await headers();
    raw = h.get('x-anon-token')?.trim() || null;
    if (!raw) {
      const c = await cookies().catch(() => null);
      raw = c?.get('ca_anon')?.value || null;
    }
  } catch { /* headers unavailable */ }
  if (!raw) return null;
  const hit = anonCache.get(raw);
  if (hit && Date.now() - hit.at < 60000) return hit.anonId;
  const anon = await existingAnon().catch(() => null);
  if (anonCache.size > 1000) anonCache.clear();
  anonCache.set(raw, { anonId: anon?.id || null, at: Date.now() });
  return anon?.id || null;
}

export async function GET() {
  const t0 = performance.now();
  const [{ participants, cache }, cred, anonId] = await Promise.all([
    getParticipants(),
    requestCredential().catch(() => null),
    selfAnonId().catch(() => null),
  ]);
  const self = { userId: cred?.id || null, anonId: anonId || null };
  const counts = countPresence(participants, Date.now(), self);
  const dur = Math.max(0, performance.now() - t0);
  return NextResponse.json({ ...counts, updatedAt: new Date().toISOString() },
    { headers: { 'Cache-Control': 'no-store',
        'Server-Timing': `presence;dur=${dur.toFixed(1)}`,
        'x-presence-cache': cache } });
}
