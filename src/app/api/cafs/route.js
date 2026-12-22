import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { isOnlineNow } from '@/lib/presence-online';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
import { sortOnlineFirst } from '@/lib/presence-counts';
import { favoriteCafIds } from '@/lib/favorites';
export const dynamic = 'force-dynamic';
// Mirrors src/app/cafs/page.js filtering. Accepts the API param names
// (search, timezone, language) and the page's (q, tz, lang), plus
// `online=1` for currently-online CAFs only (presence seen <90s ago).
// Availability / price-tier filters were removed from the UI Dec 20 2026.
// Legacy max/maxCents price params are IGNORED (not just unlinked): a
// price filter would let anyone binary-search a CAF's suggested amount,
// which is only revealed in the authenticated payment sheet (P0).
export async function GET(req) {
  const sp = new URL(req.url).searchParams;
  const q = (sp.get('search') || sp.get('q') || '').toLowerCase();
  const tz = sp.get('timezone') || sp.get('tz') || '';
  const lang = (sp.get('language') || sp.get('lang') || '').toLowerCase();
  const style = (sp.get('style') || '').toLowerCase();
  const avail = sp.get('availability') || sp.get('avail') || '';
  const onlineOnly = ['1', 'true', 'yes'].includes((sp.get('online') || '').toLowerCase());
  // Sample CAF placeholders auto-hide once total accounts reach 50.
  const phState = await placeholderState(db).catch(() => null);
  let cafs = await db.user.findMany({ where: { role: 'CAF', status: 'ACTIVE' },
    include: { subsAsCaf: { where: { status: 'ACTIVE' }, select: { id: true } } },
    orderBy: { createdAt: 'asc' } }).catch(() => []);
  const zones = [...new Set(cafs.map(c => c.timezone))];
  // Presence: participant heartbeat (8s while logged in) or user activity.
  const participants = cafs.length
    ? await db.participant.findMany({ where: { userId: { in: cafs.map(c => c.id) } },
        select: { userId: true, lastSeenAt: true } }).catch(() => [])
    : [];
  const seenByUser = new Map(participants.map(p => [p.userId, p.lastSeenAt]));
  const now = Date.now();
  for (const c of cafs) c.online = !c.placeholder && isOnlineNow([seenByUser.get(c.id), c.lastSeenAt], now);
  cafs = cafs.filter(c => visibleInDirectory(c, phState));
  cafs = cafs.filter(c =>
    (!q || `${c.displayName} ${c.handle} ${c.bio} ${c.styleTags}`.toLowerCase().includes(q)) &&
    (!tz || c.timezone === tz) && (!lang || c.languages.toLowerCase().includes(lang)) &&
    (!style || c.styleTags.toLowerCase().includes(style)) &&
    (!avail || c.availability === avail) && (!onlineOnly || c.online));
  cafs = sortOnlineFirst(cafs); // online CAFs always on top by default
  const me = await currentUser().catch(() => null);
  const favIds = await favoriteCafIds(me?.id);
  return NextResponse.json({
    cafs: cafs.map(c => ({ ...publicUser(c), online: !!c.online, isFavorite: favIds.has(c.id), subscriberCount: c.subsAsCaf.length })),
    zones,
    me: publicUser(me),
  });
}
