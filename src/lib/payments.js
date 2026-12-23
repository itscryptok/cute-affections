// Payment recipient ledger + tip priority credits (Dec 19 2026).
// Recipient is always derived server-side from the CAF account row; the
// client only names a handle/amount. Payments are MOCK until the Whop
// payout/cut-% human loop closes — ledger rows say so (mock=true).
import { db } from './db.js';

// Placeholder Sample CAFs never receive tips/subscriptions.
export const isCaf = (u) => !!u && u.role === 'CAF' && u.status === 'ACTIVE' && !u.placeholder;

let anonColReady=null;
export function ensurePayerAnonColumns(){
 if(!anonColReady){anonColReady=(async()=>{
  await db.$executeRawUnsafe('ALTER TABLE "Tip" ADD COLUMN IF NOT EXISTS "payerAnonId" TEXT');
  await db.$executeRawUnsafe('ALTER TABLE "PaymentLedger" ADD COLUMN IF NOT EXISTS "payerAnonId" TEXT');
 })().catch(e=>{anonColReady=null;throw e;});}
 return anonColReady;
}
export async function recordLedger(data) {
  await ensurePayerAnonColumns().catch(()=>{});
  // Idempotent on idempotencyKey and on (type, sourceId) for backfills.
  if (data.idempotencyKey) {
    const ex = await db.paymentLedger.findUnique({ where: { idempotencyKey: data.idempotencyKey } }).catch(() => null);
    if (ex) return ex;
  }
  try {
    return await db.paymentLedger.create({ data: { currency: 'USD', mock: true, ...data } });
  } catch (e) {
    if (data.idempotencyKey) {
      const ex = await db.paymentLedger.findUnique({ where: { idempotencyKey: data.idempotencyKey } }).catch(() => null);
      if (ex) return ex;
    }
    if (data.sourceId) {
      const ex = await db.paymentLedger.findFirst({ where: { type: data.type, sourceId: data.sourceId } }).catch(() => null);
      if (ex) return ex;
    }
    throw e;
  }
}

export async function grantTipPriority({ payer, caf, tipId }) {
  if (!payer || !caf || payer.id === caf.id) return null;
  return db.priorityCredit.create({
    data: { payerUserId: payer.id, cafUserId: caf.id, cafHandle: caf.handle, sourceType: 'TIP', sourceId: tipId || null },
  });
}

// Priority summary for a payer: active subscriptions (top) + pending tip
// credits, most recent tip first.
export async function prioritySummary(userId) {
  if (!userId) return { subscriptions: [], tipCredits: [] };
  const now = new Date();
  const [subs, credits] = await Promise.all([
    db.subscription.findMany({ where: { clientId: userId, status: 'ACTIVE' }, include: { caf: true }, orderBy: { createdAt: 'desc' } }).catch(() => []),
    db.priorityCredit.findMany({ where: { payerUserId: userId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } }).catch(() => []),
  ]);
  return {
    subscriptions: subs
      .filter((s) => (!s.currentPeriodEnd || s.currentPeriodEnd > now) && isCaf(s.caf))
      .map((s) => ({ cafId: s.cafId, handle: s.caf.handle, displayName: s.caf.displayName, type: 'SUBSCRIPTION' })),
    tipCredits: credits.map((c) => ({ id: c.id, cafId: c.cafUserId, handle: c.cafHandle, type: 'TIP', createdAt: c.createdAt })),
  };
}

// CAF-facing received rows redact the payer entirely (owner Dec 22):
// a CAF sees only amount/time/status, never who tipped/subscribed.
export const ledgerRow = (l, { redactPayer = false } = {}) => ({
  id: l.id, type: l.type, sourceId: l.sourceId,
  ...(redactPayer ? {} : {
    payerUserId: l.payerUserId, payerAnonId: l.payerAnonId||null, payerHandle: l.payerHandle,
    payerLabel: String(l.payerLabel || '').replace(/^Stranger\b/, 'Guest'),
  }),
  recipientUserId: l.recipientUserId, recipientHandle: l.recipientHandle,
  recipientSubaccountId: l.recipientSubaccountId,
  amountCents: l.amountCents, currency: l.currency || 'USD',
  platformCutCents: l.platformCutCents, netCents: l.netCents,
  status: l.status, mock: l.mock !== false, whopRef: l.whopRef,
  subscriptionId: l.subscriptionId, chatId: l.chatId, createdAt: l.createdAt,
});

// Admin refund/release (Dec 22 2026). Full refund to payer via Whop;
// local ledger/tip/subscription/priority adjust only after Whop (or
// mock) success. Earnings exclude REFUNDED rows (summarizeEarnings
// counts PAID/ACTIVE only), so gross/cut/net drop automatically.
// Pending (unsettled) tips have no pay_ id and cannot be refunded.
import { refundWhopPayment, isWhopPaymentId, getWhopPayment, whopRefundedCents, refundFailureExplanation } from './whop.js';
async function markLedgerRefunded(ledger) {
  await db.paymentLedger.update({ where: { id: ledger.id }, data: { status: 'REFUNDED' } });
  if (ledger.type === 'TIP' && ledger.sourceId) {
    await db.tip.updateMany({ where: { id: ledger.sourceId }, data: { status: 'REFUNDED' } }).catch(() => {});
    await db.priorityCredit.updateMany({
      where: { sourceType: 'TIP', sourceId: ledger.sourceId, status: 'PENDING' },
      data: { status: 'REVOKED' } }).catch(() => {});
  }
  if (ledger.type === 'SUBSCRIPTION' && ledger.subscriptionId) {
    await db.subscription.updateMany({ where: { id: ledger.subscriptionId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), currentPeriodEnd: new Date(), cancelAtPeriodEnd: false } }).catch(() => {});
  }
}
export async function adminRefundPayment({ ledgerId, tipId } = {}) {
  let ledger = ledgerId
    ? await db.paymentLedger.findUnique({ where: { id: String(ledgerId) } }).catch(() => null) : null;
  let tip = null;
  if (!ledger && tipId) {
    tip = await db.tip.findUnique({ where: { id: String(tipId) } }).catch(() => null);
    if (!tip) return { ok: false, status: 404, error: 'Tip not found.' };
    ledger = await db.paymentLedger.findFirst({ where: { type: 'TIP', sourceId: tip.id } }).catch(() => null);
    if (!ledger) return { ok: false, status: 409,
      error: `This tip is ${tip.status} — Whop has not settled it yet, so there is nothing to refund. Refund becomes available once payment is confirmed.` };
  }
  if (!ledger) return { ok: false, status: 404, error: 'Payment not found.' };
  if (ledger.status === 'REFUNDED') return { ok: true, duplicate: true, ledgerId: ledger.id, status: 'REFUNDED' };
  if (!['PAID', 'ACTIVE'].includes(ledger.status)) {
    return { ok: false, status: 409, error: `Payment is ${ledger.status}, not settled — nothing to refund yet.` };
  }
  let whop = { ok: true, mock: true };
  if (ledger.mock === false) {
    if (!isWhopPaymentId(ledger.whopRef)) {
      return { ok: false, status: 409,
        error: 'No Whop payment id (pay_) stored for this settled payment — refund it in the Whop dashboard, then it will reconcile by webhook.' };
    }
    // Pre-check Whop first: if a prior attempt already refunded on
    // Whop but the response/local update was lost, self-heal locally
    // and report duplicate — never refund twice. A failed read does
    // not block: the refund call below carries a stable idempotency
    // key, so Whop itself dedupes a repeat.
    const existing = await getWhopPayment(ledger.whopRef).catch(() => ({ ok: false }));
    if (existing.ok) {
      const p = existing.payment || {};
      const refundedCents = whopRefundedCents(p);
      if (refundedCents >= ledger.amountCents || /refund/i.test(String(p.substatus || ''))) {
        await markLedgerRefunded(ledger);
        return { ok: true, duplicate: true, alreadyRefundedOnWhop: true,
          ledgerId: ledger.id, type: ledger.type, amountCents: ledger.amountCents,
          netCents: ledger.netCents, platformCutCents: ledger.platformCutCents,
          recipientHandle: ledger.recipientHandle, mock: false,
          whopRef: ledger.whopRef, status: 'REFUNDED' };
      }
    }
    whop = await refundWhopPayment({ paymentId: ledger.whopRef,
      idempotencyKey: `cuteyea-refund-${ledger.id}` });
    if (!whop.ok) return { ok: false, status: 502,
      error: `Whop refund failed — no local change made. ${whop.reason || ''} ${refundFailureExplanation(whop.reason)}`.trim() };
  }
  await markLedgerRefunded(ledger);
  return { ok: true, ledgerId: ledger.id, type: ledger.type, amountCents: ledger.amountCents,
    platformCutCents: ledger.platformCutCents, netCents: ledger.netCents,
    recipientHandle: ledger.recipientHandle, mock: ledger.mock !== false,
    whopRef: ledger.whopRef, status: 'REFUNDED' };
}
