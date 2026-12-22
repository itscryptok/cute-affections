import { NextResponse } from 'next/server';
import { headers, cookies } from 'next/headers';
import { db } from '@/lib/db';
import { ONLINE_FRESH_MS } from '@/lib/presence-online';
import { countPresence } from '@/lib/presence-counts';
import { requestCredential } from '@/lib/auth';
import { existingAnon, ensureParticipant, expireIdleChats } from '@/lib/random';
export const dynamic = 'force-dynamic';
// GET /api/presence/online — live counts of OTHER people (no identities):
// { online:{total,caf,friend,guest,host}, waiting:{...}, activeChats, freshSeconds,
//   updatedAt }. total = humans (Host counted separately). The requesting
// person is excluded via their Authorization token (logged-in) or
// x-anon-token (Guest) — never count yourself to yourself (owner Dec 20).
// The static client already sends both headers on every api() call.
// Freshness: heartbeat/activity within 90s. GET is read-only: it
// creates no session and touches no lastSeenAt. POST is the browsing
// heartbeat (below).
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

let lastIdleExpireAt = 0;
async function loadSnapshot() {
  await ensurePresenceIndex();
  // Expire idle chats before counting (throttled): previously only a
  // /api/random poll ended a 2-min idle chat, so the homepage counted
  // its members "in a chat" while the waiting screen (after Start
  // triggered expiry) showed 0 — same session, different numbers.
  if (Date.now() - lastIdleExpireAt > 10000) {
    lastIdleExpireAt = Date.now();
    await expireIdleChats().catch(() => null);
  }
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
  // In-chat counts only matched ACTIVE pairs: a CHATTING participant
  // whose ChatSession already ended (stale state) must not count.
  const chatIds = [...new Set(participants.filter(p => p.state === 'CHATTING' && p.currentChatId).map(p => p.currentChatId))];
  if (chatIds.length) {
    const active = await db.chatSession.findMany({
      where: { id: { in: chatIds }, status: 'ACTIVE' }, select: { id: true },
    }).catch(() => []);
    const activeIds = new Set(active.map(c => c.id));
    for (const p of participants) {
      if (p.currentChatId && !activeIds.has(p.currentChatId)) p.currentChatId = null;
    }
  }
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
  // Dec 22 bug: stale-while-revalidate served the PREVIOUS snapshot on
  // every poll (15s apart), so the homepage line was always one poll
  // behind — a second visitor could not see the first person online,
  // then clicked Start and connected to them. Await the singleflight
  // refresh instead: concurrent bursts still share one query pair and
  // the 2.5s cache still absorbs repeats, but counts are never older
  // than CACHE_MS.
  return { participants: await inflight, cache: snapshot ? 'refresh' : 'miss' };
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

// POST /api/presence/online — browsing heartbeat + counts (Dec 22 bug:
// two people joined, the second could not see the first online).
// Logged-in clients already heartbeat every 8s, but a Guest merely
// browsing the homepage/gate had no participant row / fresh lastSeenAt,
// so they were invisible until they tapped Start. The homepage line
// now POSTs on each tick: ensureParticipant creates/touches the
// participant (state unchanged — browsing Guests stay OFFLINE /
// wantsChat=false, never queued or matched) and returns the same
// self-excluded counts as GET. anonToken is returned so a first-time
// Guest persists the identity Start will reuse.
export async function POST() {
  const { participant, user, anon, anonToken } = await ensureParticipant();
  if (anon?.status === 'BANNED') return NextResponse.json({ error: 'This session is banned.' }, { status: 403 });
  // Dec 22 bug: owner matched without clicking Start. A Guest whose
  // earlier chat ended is auto-requeued WAITING/wantsChat (partner-left
  // rematch), and this homepage browsing heartbeat kept refreshing
  // lastSeenAt, so the stale queue place never expired — the next
  // person to Start matched someone merely browsing the homepage.
  // Browsing home = not queueing: dequeue Guests with no active chat.
  // (Waiting screen polls /api/random, not this; logged-in users have
  // the explicit Go-available toggle, so they are untouched.)
  if (!user && !participant.currentChatId &&
      (participant.state === 'WAITING' || participant.wantsChat)) {
    await db.participant.update({ where: { id: participant.id },
      data: { state: 'OFFLINE', wantsChat: false, available: false, queueSince: null } }).catch(() => {});
    snapshot = null; // counts must not keep showing the stale waiter
  }
  const { participants, cache } = await getParticipants();
  const self = { userId: user?.id || participant.userId || null, anonId: anon?.id || participant.anonId || null };
  const counts = countPresence(participants, Date.now(), self);
  return NextResponse.json({ ...counts, anonToken: anonToken || null, updatedAt: new Date().toISOString() },
    { headers: { 'Cache-Control': 'no-store', 'x-presence-cache': cache } });
}
