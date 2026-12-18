import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
export const dynamic = 'force-dynamic';
// Mirrors src/app/cafs/page.js filtering. Accepts the API param names
// (search, timezone, language, availability) and the page's (q, tz, lang, avail).
// `max` is max $/month (as on the page); `maxCents` is accepted as an alternative.
export async function GET(req) {
  const sp = new URL(req.url).searchParams;
  const q = (sp.get('search') || sp.get('q') || '').toLowerCase();
  const tz = sp.get('timezone') || sp.get('tz') || '';
  const lang = (sp.get('language') || sp.get('lang') || '').toLowerCase();
  const style = (sp.get('style') || '').toLowerCase();
  const max = Number(sp.get('max') || 0);
  const maxCents = Number(sp.get('maxCents') || 0);
  const avail = sp.get('availability') || sp.get('avail') || '';
  let cafs = await db.user.findMany({ where: { role: 'CAF', status: 'ACTIVE' },
    include: { subsAsCaf: { where: { status: 'ACTIVE' }, select: { id: true } } },
    orderBy: { createdAt: 'asc' } }).catch(() => []);
  const zones = [...new Set(cafs.map(c => c.timezone))];
  cafs = cafs.filter(c =>
    (!q || `${c.displayName} ${c.handle} ${c.bio} ${c.styleTags}`.toLowerCase().includes(q)) &&
    (!tz || c.timezone === tz) && (!lang || c.languages.toLowerCase().includes(lang)) &&
    (!style || c.styleTags.toLowerCase().includes(style)) &&
    (!max || c.priceCents <= max * 100) && (!maxCents || c.priceCents <= maxCents) &&
    (!avail || c.availability === avail));
  const me = await currentUser().catch(() => null);
  return NextResponse.json({
    cafs: cafs.map(c => ({ ...publicUser(c), subscriberCount: c.subsAsCaf.length })),
    caps: cafs.map(c => ({ ...publicUser(c), subscriberCount: c.subsAsCaf.length })),
    zones,
    me: publicUser(me),
  });
}
