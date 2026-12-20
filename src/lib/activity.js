// /addy presence activity log (Dec 20 2026): who was online, when, and
// whether they were browsing, waiting to chat, or in a chat. Admin-only
// (served solely through /api/addy/data). No message content is recorded.
// Table is created lazily with idempotent DDL (shared emus-db, no new DB),
// same pattern as AdminGate. Recording is transition-only and best-effort:
// a logging failure must never break chat/presence.
import crypto from 'crypto';
import { db } from './db.js';

let tableReady = null;
export function ensureActivityTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await db.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "PresenceActivity" (
          "id" TEXT NOT NULL,
          "participantId" TEXT NOT NULL,
          "userId" TEXT,
          "anonId" TEXT,
          "label" TEXT NOT NULL,
          "handle" TEXT,
          "roleLabel" TEXT NOT NULL,
          "event" TEXT NOT NULL,
          "state" TEXT NOT NULL,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "PresenceActivity_pkey" PRIMARY KEY ("id"))`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "PresenceActivity_createdAt_idx" ON "PresenceActivity" ("createdAt")`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "PresenceActivity_participantId_createdAt_idx" ON "PresenceActivity" ("participantId", "createdAt")`);
    })().catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

const guestLabel = (label) => String(label || '').replace(/^Stranger\b/, 'Guest');

export function activityRole(p) {
  if (!p) return 'Guest';
  if (p.handle === 'cuteyea_host') return 'Host';
  if (p.kind === 'ANON' || !p.userId) return 'Guest';
  if (p.role === 'CAF') return 'CAF';
  if (p.role === 'ADMIN') return 'Admin';
  return 'Friend';
}

export function activityState(p) {
  if (!p) return 'browsing';
  if (p.currentChatId || p.state === 'CHATTING') return 'in-chat';
  if (p.state === 'WAITING' && p.wantsChat) return 'waiting';
  if (p.state === 'OFFLINE') return 'left';
  return 'browsing';
}

// Record a presence transition. event: joined|browsing|waiting|in-chat|left
// Deduped: repeating the same state for the same participant is skipped,
// so 8s heartbeats / chat polls do not flood the log.
export async function recordActivity(participant, event, state) {
  try {
    if (!participant?.id) return;
    const st = state || activityState(participant);
    const ev = event || st;
    await ensureActivityTable();
    const last = await db.$queryRawUnsafe(
      'SELECT "event","state" FROM "PresenceActivity" WHERE "participantId" = $1 ORDER BY "createdAt" DESC LIMIT 1',
      participant.id);
    if (last[0] && last[0].state === st && last[0].event === ev) return;
    // A plain heartbeat in the same state adds nothing.
    if (last[0] && last[0].state === st && (ev === 'browsing' || ev === 'waiting' || ev === 'in-chat')) return;
    await db.$executeRawUnsafe(
      `INSERT INTO "PresenceActivity"
        ("id","participantId","userId","anonId","label","handle","roleLabel","event","state")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      crypto.randomUUID(), participant.id, participant.userId || null,
      participant.anonId || null,
      guestLabel(participant.displayName || participant.handle || 'Guest'),
      participant.handle || null, activityRole(participant), ev, st);
  } catch { /* best-effort: never break the caller */ }
}

// Recent activity for /addy: raw events (newest first) + a per-person
// summary with first/last seen and current state. `sinceMinutes` bounds
// the window; summary firstSeen is within that window.
export async function listActivity(sinceMinutes = 20, limit = 1000) {
  await ensureActivityTable();
  const since = new Date(Date.now() - Math.max(1, sinceMinutes) * 60000);
  const rows = await db.$queryRawUnsafe(
    `SELECT "id","participantId","userId","anonId","label","handle","roleLabel","event","state","createdAt"
     FROM "PresenceActivity" WHERE "createdAt" >= $1
     ORDER BY "createdAt" DESC LIMIT $2`, since, limit);
  const events = rows.map((r) => ({ ...r, label: guestLabel(r.label) }));
  const byPerson = new Map();
  for (const e of [...events].reverse()) {
    const cur = byPerson.get(e.participantId) || {
      participantId: e.participantId, label: e.label, handle: e.handle,
      roleLabel: e.roleLabel, firstSeenAt: e.createdAt, lastSeenAt: e.createdAt,
      state: e.state, events: 0,
    };
    cur.label = e.label; cur.handle = e.handle; cur.roleLabel = e.roleLabel;
    cur.lastSeenAt = e.createdAt; cur.state = e.state; cur.events += 1;
    byPerson.set(e.participantId, cur);
  }
  const people = [...byPerson.values()]
    .sort((a, b) => new Date(b.lastSeenAt) - new Date(a.lastSeenAt));
  return { sinceMinutes, events, people };
}
