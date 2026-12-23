// Whop payment reconciliation (Dec 22 2026): settle PENDING_PAYMENT
// tips/subscriptions by reading the CAF subaccount's payments back
// from Whop, for when the payment.succeeded webhook never arrived
// (direct charges need child_resource_events=true on the platform
// webhook). Same local effects as the webhook: PAID/ACTIVE, ledger
// with pay_ ref, tip priority, notify. Idempotent; never refunds or
// withdraws; payer identity never enters CAF-facing views.
import { db } from './db.js';
import { recordLedger, grantTipPriority } from './payments.js';
import { notify } from './notify.js';
import {
  whopMode, listWhopPayments, whopPaymentMatches, ensureWhopWebhookChildEvents,
} from './whop.js';

export async function settleTipFromWhopPayment(tip, payment) {
  const claimed = await db.tip.updateMany({
    where: { id: tip.id, status: 'PENDING_PAYMENT' },
    data: { status: 'PAID' },
  });
  if (claimed.count !== 1) return 'duplicate';
  await recordLedger({ type: 'TIP', sourceId: tip.id,
    payerUserId: tip.payerUserId, payerAnonId: tip.payerAnonId || null, payerHandle: null, payerLabel: tip.payerLabel,
    recipientUserId: tip.recipientUserId, recipientHandle: tip.recipientHandle,
    recipientSubaccountId: tip.recipientSubaccountId, amountCents: tip.amountCents,
    platformCutCents: tip.platformCutCents, netCents: tip.netCents, status: 'PAID', mock: false,
    whopRef: payment.id, chatId: tip.chatId,
    idempotencyKey: `tip-whop-reconcile:${payment.id}` }).catch(() => {});
  if (tip.payerUserId) {
    const payer = await db.user.findUnique({ where: { id: tip.payerUserId } }).catch(() => null);
    const caf = await db.user.findUnique({ where: { id: tip.recipientUserId } }).catch(() => null);
    if (payer && caf) await grantTipPriority({ payer, caf, tipId: tip.id }).catch(() => null);
  }
  await notify(tip.recipientUserId, { type: 'TIP_RECEIVED',
    title: `You received a $${(tip.amountCents / 100).toFixed(2)} tip`,
    body: `Your 80% is $${(tip.netCents / 100).toFixed(2)} before WHOP merchant fees. Your Whop balance after fees is shown in your earnings.`,
    link: '#/subscriptions' }).catch(() => {});
  return 'tip-paid';
}

export async function settleSubscriptionFromWhopPayment(sub, payment) {
  const claimed = await db.subscription.updateMany({
    where: { id: sub.id, status: 'PENDING_PAYMENT' },
    data: { status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 30 * 864e5),
      cancelAtPeriodEnd: false, cancelledAt: null,
      ...(payment.membership_id ? { whopSubscriptionId: String(payment.membership_id) } : {}) },
  });
  if (claimed.count !== 1) return 'duplicate';
  const cut = sub.platformCutCents;
  await recordLedger({ type: 'SUBSCRIPTION', sourceId: `${sub.id}:${payment.id}`,
    subscriptionId: sub.id,
    payerUserId: sub.clientId, payerHandle: sub.client?.handle || null,
    payerLabel: sub.client?.displayName || '',
    recipientUserId: sub.cafId, recipientHandle: sub.caf?.handle || '',
    recipientSubaccountId: sub.caf?.whopSubaccountId || null,
    amountCents: sub.priceCents, platformCutCents: cut,
    netCents: sub.priceCents - cut, status: 'ACTIVE', mock: false,
    whopRef: payment.id,
    idempotencyKey: `sub-whop-reconcile:${payment.id}` }).catch(() => {});
  if (sub.client && sub.caf) {
    await notify(sub.cafId, { type: 'NEW_SUBSCRIBER',
      title: `${sub.client.displayName} subscribed to you`,
      body: `$${sub.priceCents / 100}/month — your diary DM with them is open. Your 80% is before WHOP merchant fees; your Whop balance after fees is shown in your earnings.`,
      actorHandle: sub.client.handle, link: `#/messages/${sub.client.handle}` }).catch(() => {});
  }
  return 'subscription-active';
}

// Reconcile one CAF's pending rows. Fast no-op when nothing pending.
export async function reconcilePendingForRecipient(user) {
  if (!user || whopMode() === 'mock') return { settled: 0 };
  const [tips, subs] = await Promise.all([
    db.tip.findMany({ where: { recipientUserId: user.id, status: 'PENDING_PAYMENT' }, take: 50 }).catch(() => []),
    db.subscription.findMany({ where: { cafId: user.id, status: 'PENDING_PAYMENT' }, include: { client: true, caf: true }, take: 50 }).catch(() => []),
  ]);
  if (!tips.length && !subs.length) return { settled: 0 };
  ensureWhopWebhookChildEvents().catch(() => {});
  const accountIds = [...new Set([
    user.whopSubaccountId,
    ...tips.map((t) => t.recipientSubaccountId),
  ].filter((id) => /^biz_/.test(String(id || ''))))];
  let settled = 0;
  for (const accountId of accountIds) {
    const payments = await listWhopPayments(accountId).catch(() => []);
    for (const tip of tips) {
      const payment = payments.find((p) => whopPaymentMatches(p, {
        kind: 'tip', referenceId: tip.id, checkoutId: tip.whopTipId,
        amountCents: tip.amountCents, accountId }));
      if (payment && await settleTipFromWhopPayment(tip, payment) === 'tip-paid') settled += 1;
    }
    for (const sub of subs) {
      const payment = payments.find((p) => whopPaymentMatches(p, {
        kind: 'subscription', referenceId: sub.id, checkoutId: sub.whopSubscriptionId,
        amountCents: sub.priceCents, accountId }));
      if (payment && await settleSubscriptionFromWhopPayment(sub, payment) === 'subscription-active') settled += 1;
    }
  }
  return { settled };
}

// Admin view: reconcile every recipient with pending rows (bounded).
export async function reconcileAllPending() {
  if (whopMode() === 'mock') return { settled: 0 };
  const [tipRows, subRows] = await Promise.all([
    db.tip.findMany({ where: { status: 'PENDING_PAYMENT' }, select: { recipientUserId: true }, take: 200 }).catch(() => []),
    db.subscription.findMany({ where: { status: 'PENDING_PAYMENT' }, select: { cafId: true }, take: 200 }).catch(() => []),
  ]);
  const ids = [...new Set([...tipRows.map((t) => t.recipientUserId), ...subRows.map((s) => s.cafId)])].slice(0, 25);
  let settled = 0;
  for (const id of ids) {
    const user = await db.user.findUnique({ where: { id } }).catch(() => null);
    if (user) settled += (await reconcilePendingForRecipient(user).catch(() => ({ settled: 0 }))).settled;
  }
  return { settled };
}
