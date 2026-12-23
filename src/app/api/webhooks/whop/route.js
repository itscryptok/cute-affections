import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyWhopWebhook, classifyWhopEvent, platformCutCentsFor } from '@/lib/whop';
import { recordLedger, grantTipPriority } from '@/lib/payments';
import { notify } from '@/lib/notify';
import { notifyCafOfRefund } from '@/lib/admin-chat';
export const dynamic = 'force-dynamic';

// Whop webhook (live wiring Dec 21 2026). Standard Webhooks signature
// verification over the RAW body; unsigned/stale/mismatched deliveries
// are rejected 401 and nothing is trusted. Verified payment.succeeded
// events activate the pending tip/subscription named in the checkout
// metadata (cuteyea_tip_id / cuteyea_subscription_id), write the
// recipient ledger (mock:false, 20% cut), grant tip priority and
// notify — idempotently, so Whop retries/replays change nothing twice.
// The platform webhook must be created with child_resource_events=true
// or subaccount (direct-charge) payments never arrive here.
export async function POST(req) {
  const rawBody = await req.text().catch(() => '');
  const verdict = verifyWhopWebhook({
    rawBody,
    id: req.headers.get('webhook-id'),
    timestamp: req.headers.get('webhook-timestamp'),
    signature: req.headers.get('webhook-signature'),
  });
  if (!verdict.ok) {
    return NextResponse.json({ received: true, trusted: false, reason: verdict.reason }, { status: 401 });
  }
  let event = {};
  try { event = JSON.parse(rawBody || '{}'); } catch { /* verified but unparseable: ack, no-op */ }
  const kind = classifyWhopEvent(event);
  const data = event.data || event;
  const meta = data.metadata || data.checkout_configuration?.metadata || event.metadata || {};
  let handled = 'ignored';
  try {
    if (kind === 'PAYMENT_SUCCEEDED' && meta.cuteyea_kind === 'tip' && meta.cuteyea_tip_id) {
      handled = await settleTip(meta, data, req.headers.get('webhook-id'));
    } else if (kind === 'PAYMENT_SUCCEEDED' && meta.cuteyea_kind === 'subscription' && meta.cuteyea_subscription_id) {
      handled = await settleSubscription(meta, data, req.headers.get('webhook-id'));
    } else if (kind === 'REFUND') {
      handled = await reconcileRefund(data);
    } else if (kind === 'SUBSCRIPTION_ENDED') {
      handled = await endSubscription(data);
    } else if (kind === 'KYC_UPDATE') {
      handled = await noteKyc(data, meta);
    }
  } catch {
    // Verified event, local failure: 500 so Whop retries the delivery.
    return NextResponse.json({ received: true, trusted: true, kind, handled: 'error' }, { status: 500 });
  }
  return NextResponse.json({ received: true, trusted: true, kind, handled });
}

async function settleTip(meta, data, webhookId) {
  const tip = await db.tip.findUnique({ where: { id: String(meta.cuteyea_tip_id) } }).catch(() => null);
  if (!tip) return 'tip-not-found';
  if (tip.status === 'PAID') return 'duplicate';
  const claimed = await db.tip.updateMany({
    where: { id: tip.id, status: { not: 'PAID' } },
    data: { status: 'PAID' },
  });
  if (claimed.count !== 1) return 'duplicate';
  await recordLedger({ type: 'TIP', sourceId: tip.id,
    payerUserId: tip.payerUserId, payerAnonId: tip.payerAnonId||null, payerHandle: null, payerLabel: tip.payerLabel,
    recipientUserId: tip.recipientUserId, recipientHandle: tip.recipientHandle,
    recipientSubaccountId: tip.recipientSubaccountId, amountCents: tip.amountCents,
    platformCutCents: tip.platformCutCents, netCents: tip.netCents, status: 'PAID', mock: false,
    whopRef: data.id || tip.whopTipId, chatId: tip.chatId,
    idempotencyKey: `tip-whop:${webhookId}` }).catch(() => {});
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

async function settleSubscription(meta, data, webhookId) {
  const sub = await db.subscription.findUnique({
    where: { id: String(meta.cuteyea_subscription_id) }, include: { client: true, caf: true },
  }).catch(() => null);
  if (!sub) return 'subscription-not-found';
  const membershipId = data.membership_id || data.membership?.id || null;
  const periodEnd = new Date(Date.now() + 30 * 864e5);
  const wasPending = sub.status !== 'ACTIVE';
  await db.subscription.update({ where: { id: sub.id }, data: {
    status: 'ACTIVE', currentPeriodEnd: periodEnd, cancelAtPeriodEnd: false, cancelledAt: null,
    ...(membershipId ? { whopSubscriptionId: String(membershipId) } : {}),
  } });
  const cut = sub.platformCutCents ?? platformCutCentsFor(sub.priceCents);
  await recordLedger({ type: 'SUBSCRIPTION', sourceId: `${sub.id}:${data.id || webhookId}`,
    subscriptionId: sub.id,
    payerUserId: sub.clientId, payerHandle: sub.client?.handle || null,
    payerLabel: sub.client?.displayName || '',
    recipientUserId: sub.cafId, recipientHandle: sub.caf?.handle || meta.recipient_handle || '',
    recipientSubaccountId: sub.caf?.whopSubaccountId || null,
    amountCents: sub.priceCents, platformCutCents: cut,
    netCents: sub.priceCents - cut, status: 'ACTIVE', mock: false,
    whopRef: data.id || membershipId || sub.whopSubscriptionId,
    idempotencyKey: `sub-whop:${webhookId}` }).catch(() => {});
  if (wasPending && sub.client && sub.caf) {
    await notify(sub.cafId, { type: 'NEW_SUBSCRIBER',
      title: `${sub.client.displayName} subscribed to you`,
      body: `$${sub.priceCents / 100}/month — your diary DM with them is open. Your 80% is before WHOP merchant fees; your Whop balance after fees is shown in your earnings.`,
      actorHandle: sub.client.handle, link: `#/messages/${sub.client.handle}` }).catch(() => {});
  }
  return wasPending ? 'subscription-active' : 'subscription-renewed';
}

async function endSubscription(data) {
  const membershipId = data.id || data.membership_id || null;
  if (!membershipId) return 'ignored';
  const sub = await db.subscription.findFirst({ where: { whopSubscriptionId: String(membershipId) } }).catch(() => null);
  if (!sub || sub.status === 'CANCELLED') return 'ignored';
  await db.subscription.update({ where: { id: sub.id }, data: {
    status: 'CANCELLED', cancelledAt: new Date(),
    currentPeriodEnd: sub.currentPeriodEnd && sub.currentPeriodEnd > new Date() ? sub.currentPeriodEnd : new Date(),
  } });
  return 'subscription-ended';
}

async function noteKyc(data, meta) {
  // identity_profile.updated says a profile changed, not its new state;
  // never mark payout-ready from the payload alone. Record that
  // onboarding is in motion; the Whop payouts portal is the source of
  // truth for verification/withdrawal.
  const accountId = data.account_id || data.company_id || meta.account_id || null;
  if (!accountId) return 'ignored';
  const user = await db.user.findFirst({ where: { whopSubaccountId: String(accountId) } }).catch(() => null);
  if (!user || ['VERIFIED', 'PAYOUT_READY'].includes(user.kycStatus)) return 'ignored';
  await db.user.update({ where: { id: user.id }, data: { kycStatus: 'ONBOARDING_PENDING' } }).catch(() => {});
  return 'kyc-noted';
}

// Refund issued in Whop dashboard (or by /addy): reconcile locally.
async function reconcileRefund(data) {
  const paymentId = data.payment_id || data.payment?.id || null;
  if (!paymentId) return 'ignored';
  const ledger = await db.paymentLedger.findFirst({ where: { whopRef: String(paymentId) } }).catch(() => null);
  if (!ledger || ledger.status === 'REFUNDED') return ledger ? 'duplicate' : 'payment-not-found';
  await db.paymentLedger.update({ where: { id: ledger.id }, data: { status: 'REFUNDED' } });
  if (ledger.type === 'TIP' && ledger.sourceId) {
    await db.tip.updateMany({ where: { id: ledger.sourceId }, data: { status: 'REFUNDED' } }).catch(() => {});
    await db.priorityCredit.updateMany({ where: { sourceType: 'TIP', sourceId: ledger.sourceId, status: 'PENDING' }, data: { status: 'REVOKED' } }).catch(() => {});
  }
  if (ledger.type === 'SUBSCRIPTION' && ledger.subscriptionId) {
    await db.subscription.updateMany({ where: { id: ledger.subscriptionId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), currentPeriodEnd: new Date(), cancelAtPeriodEnd: false } }).catch(() => {});
  }
  // Refund awareness: tell the CAF in their admin thread (deduped by
  // refund reference, so an /addy refund + this webhook send one).
  await notifyCafOfRefund(ledger).catch(() => null);
  return 'refund-reconciled';
}
