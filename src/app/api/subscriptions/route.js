import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { ledgerRow, prioritySummary } from '@/lib/payments';
import { earningsFor } from '@/lib/earnings';
export const dynamic = 'force-dynamic';
// Mirrors src/app/subscriptions/page.js: my subscriptions + tips I sent.
export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const subs = await db.subscription.findMany({ where: { clientId: me.id },
    include: { caf: true }, orderBy: { createdAt: 'desc' } });
  const tips = await db.tip.findMany({ where: { payerUserId: me.id },
    orderBy: { createdAt: 'desc' }, take: 20 });
  // Batch 4: a CAF also sees their subscribers and tips received here
  // (the Subs tab is where the check-in composer entry lives).
  const [mySubscribers, tipsReceived] = me.role === 'CAF' ? await Promise.all([
    db.subscription.findMany({ where: { cafId: me.id, status: 'ACTIVE' },
      include: { client: true }, orderBy: { createdAt: 'desc' } }).catch(() => []),
    db.tip.findMany({ where: { recipientUserId: me.id },
      orderBy: { createdAt: 'desc' }, take: 20 }).catch(() => []),
  ]) : [[], []];
  const [ledgerSent, ledgerReceived, priority] = await Promise.all([
    db.paymentLedger.findMany({ where: { payerUserId: me.id }, orderBy: { createdAt: 'desc' }, take: 50 }).catch(() => []),
    me.role === 'CAF'
      ? db.paymentLedger.findMany({ where: { recipientUserId: me.id }, orderBy: { createdAt: 'desc' }, take: 50 }).catch(() => [])
      : Promise.resolve([]),
    prioritySummary(me.id),
  ]);
  const earnings = me.role === 'CAF' ? await earningsFor(me).catch(() => null) : null;
  return NextResponse.json({
    earnings,
    ledgerSent: ledgerSent.map(ledgerRow),
    ledgerReceived: ledgerReceived.map(ledgerRow),
    priority,
    subscriptions: subs.map(s => ({
      id: s.id, status: s.status, priceCents: s.priceCents,
      platformCutCents: s.platformCutCents,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd, currentPeriodEnd: s.currentPeriodEnd,
      createdAt: s.createdAt, caf: publicUser(s.caf),
    })),
    tips: tips.map(t => ({
      id: t.id, amountCents: t.amountCents, platformCutCents: t.platformCutCents,
      netCents: t.netCents, recipientHandle: t.recipientHandle,
      status: t.status, createdAt: t.createdAt,
    })),
    subscribers: mySubscribers.map(s => ({
      id: s.id, status: s.status, priceCents: s.priceCents, createdAt: s.createdAt,
      currentPeriodEnd: s.currentPeriodEnd, cancelAtPeriodEnd: s.cancelAtPeriodEnd,
      friend: publicUser(s.client), checkinsOptIn: s.client.checkinsOptIn !== false,
    })),
    tipsReceived: tipsReceived.map(t => ({
      id: t.id, amountCents: t.amountCents, platformCutCents: t.platformCutCents,
      netCents: t.netCents, payerLabel: String(t.payerLabel || '').replace(/^Stranger\b/, 'Guest'), payerUserId: t.payerUserId,
      status: t.status, createdAt: t.createdAt,
    })),
    checkinsOptIn: me.checkinsOptIn !== false,
    me: publicUser(me),
  });
}
