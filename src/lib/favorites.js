import { db } from './db.js';
import { notify } from './notify.js';
import { ONLINE_FRESH_MS } from './presence-online.js';
let ready=null;
export function ensureFavoriteTable(){
 if(!ready){ready=(async()=>{
  await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "Favorite" ("id" TEXT NOT NULL,"userId" TEXT NOT NULL,"cafId" TEXT NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,CONSTRAINT "Favorite_pkey" PRIMARY KEY ("id"))`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "Favorite_userId_cafId_key" ON "Favorite" ("userId","cafId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Favorite_userId_createdAt_idx" ON "Favorite" ("userId","createdAt")`);
  // Dec 23 2026: notify-me-when-favorite-online toggle columns.
  await db.$executeRawUnsafe(`ALTER TABLE "Favorite" ADD COLUMN IF NOT EXISTS "notifyOnline" BOOLEAN NOT NULL DEFAULT false`);
  await db.$executeRawUnsafe(`ALTER TABLE "Favorite" ADD COLUMN IF NOT EXISTS "lastNotifiedOnlineAt" TIMESTAMP(3)`);
 })().catch(e=>{ready=null;throw e;});}
 return ready;
}
export async function favoriteCafIds(userId){
 if(!userId) return new Set();
 await ensureFavoriteTable().catch(()=>{});
 const rows=await db.favorite.findMany({where:{userId},select:{cafId:true}}).catch(()=>[]);
 return new Set(rows.map(r=>r.cafId));
}
// Pure decision (unit-tested): a favorite "came online" when they were
// not seen within the online freshness window before this heartbeat.
// Several watchers may all be notified for the same CAF (owner Dec 23:
// accepted — joining is then first-come, and favorite-CAF matching
// priority helps whoever is already waiting).
export function cameOnline(prevSeenAt, now = Date.now()) {
  if (!prevSeenAt) return true;
  const t = new Date(prevSeenAt).getTime();
  return !Number.isFinite(t) || now - t >= ONLINE_FRESH_MS;
}
export const FAVORITE_ONLINE_MIN_GAP_MS = 10 * 60 * 1000;
// Called from ensureParticipant on a registered user's heartbeat when
// they transition offline -> online. Atomic claim per watcher row
// (updateMany on the stale lastNotifiedOnlineAt) so concurrent
// heartbeats cannot double-notify; 10-minute floor stops flap spam.
// Never throws: a notification failure must not break presence/chat.
export async function notifyFavoriteWatchers(user, prevSeenAt, now = Date.now()) {
  try {
    if (!user?.id || user.placeholder || user.handle === 'cuteyea_host') return 0;
    await ensureFavoriteTable();
    const watchers = await db.favorite.findMany({
      where: { cafId: user.id, notifyOnline: true },
      select: { id: true, userId: true },
    }).catch(() => []);
    let sent = 0;
    const prevMs = prevSeenAt ? new Date(prevSeenAt).getTime() : 0;
    for (const w of watchers) {
      if (w.userId === user.id) continue;
      const claim = await db.favorite.updateMany({
        where: { id: w.id, notifyOnline: true, AND: [
          { OR: [{ lastNotifiedOnlineAt: null },
                 { lastNotifiedOnlineAt: { lt: new Date(prevMs || now) } }] },
          { OR: [{ lastNotifiedOnlineAt: null },
                 { lastNotifiedOnlineAt: { lt: new Date(now - FAVORITE_ONLINE_MIN_GAP_MS) } }] },
        ] },
        data: { lastNotifiedOnlineAt: new Date(now) },
      }).catch(() => ({ count: 0 }));
      if (!claim.count) continue;
      const n = await notify(w.userId, {
        type: 'FAVORITE_ONLINE',
        title: `@${user.handle} is online`,
        body: `Your favorite @${user.handle} just came online. Join chat now — favorites are matched to you first.`,
        actorHandle: user.handle,
        link: '#/chat',
      });
      if (n) sent++;
    }
    return sent;
  } catch { return 0; }
}
