import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
export const dynamic = 'force-dynamic';
// Mirrors src/app/subscriptions/page.js: my subscriptions + tips I sent.
export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const subs = await db.subscription.findMany({ where: { clientId: me.id },
    include: { caf: true }, orderBy: { createdAt: 'desc' } });
  const tips = await db.tip.findMany({ where: { payerUserId: me.id },
    orderBy: { createdAt: 'desc' }, take: 20 });
  return NextResponse.json({
    subscriptions: subs.map(s => ({
      id: s.id, status: s.status, priceCents: s.priceCents,
      platformCutCents: s.platformCutCents,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd, currentPeriodEnd: s.currentPeriodEnd,
      createdAt: s.createdAt, caf: publicUser(s.caf), cap: publicUser(s.caf),
    })),
    tips: tips.map(t => ({
      id: t.id, amountCents: t.amountCents, platformCutCents: t.platformCutCents,
      netCents: t.netCents, recipientHandle: t.recipientHandle,
      status: t.status, createdAt: t.createdAt,
    })),
    me: publicUser(me),
  });
}
