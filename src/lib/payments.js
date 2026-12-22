// Payment recipient ledger + tip priority credits (Dec 19 2026).
// Recipient is always derived server-side from the CAF account row; the
// client only names a handle/amount. Payments are MOCK until the Whop
// payout/cut-% human loop closes — ledger rows say so (mock=true).
import { db } from './db';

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
