// CAF earnings + lazy payout state (Dec 21 2026).
// Ledger rows are the source of truth for gross / 20% cut / CAF 80%
// before WHOP merchant fees. Whop's own balance (after fees) is read
// back separately in earningsFor when available.
// Withdrawal requests persist in a lazily-created table (shared emus-db,
// idempotent DDL, same pattern as PresenceActivity/AdminGate).
// Mock mode: balances are display-only, available-now is $0 and every
// withdrawal stays PENDING_PAYOUT_SETUP — no real money claim.
import crypto from 'crypto';
import { db } from './db.js';
import { payoutState, ensureLazySubaccount, requestWithdrawal, getWhopAccountBalance } from './whop.js';
import { reconcilePendingForRecipient } from './whop-reconcile.js';

let tableReady = null;
export function ensurePayoutTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await db.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "PayoutRequest" (
          "id" TEXT NOT NULL,
          "userId" TEXT NOT NULL,
          "handle" TEXT NOT NULL,
          "amountCents" INTEGER NOT NULL,
          "currency" TEXT NOT NULL DEFAULT 'USD',
          "status" TEXT NOT NULL DEFAULT 'PENDING_PAYOUT_SETUP',
          "mock" BOOLEAN NOT NULL DEFAULT true,
          "whopRef" TEXT,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "PayoutRequest_pkey" PRIMARY KEY ("id"))`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "PayoutRequest_userId_createdAt_idx" ON "PayoutRequest" ("userId", "createdAt")`);
    })().catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

const sum = (rows, f) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);

// Pure summary (unit-tested). Rows: PaymentLedger-shaped.
export function summarizeEarnings(rows = [], withdrawals = [], state = {}) {
  // Only settled rows count: a live Whop checkout still awaiting its
  // payment.succeeded webhook (PENDING_PAYMENT) is not earnings yet.
  rows = rows.filter((r) => ['PAID', 'ACTIVE'].includes(r.status || 'PAID'));
  // Once Whop is configured (production/sandbox), mock ledger rows are
  // demo/blocked records, not money: they must never become gross,
  // net-withdrawable or available balance. Pure mock mode (no API key)
  // keeps display-only mock balances.
  if (state && state.mock === false) rows = rows.filter((r) => r.mock !== true);
  const tips = rows.filter((r) => r.type === 'TIP');
  const subs = rows.filter((r) => r.type === 'SUBSCRIPTION');
  const grossCents = sum(rows, (r) => r.amountCents);
  const platformCutCents = sum(rows, (r) => r.platformCutCents);
  const netCents = sum(rows, (r) => r.netCents);
  const withdrawnCents = sum(withdrawals.filter((w) => w.status === 'PAID'), (w) => w.amountCents);
  const withdrawalPendingCents = sum(
    withdrawals.filter((w) => ['PENDING_PAYOUT_SETUP', 'PENDING', 'PROCESSING'].includes(w.status)),
    (w) => w.amountCents);
  const netWithdrawableCents = Math.max(0, netCents - withdrawnCents - withdrawalPendingCents);
  const availableCents = state.payoutReady && !state.mock ? netWithdrawableCents : 0;
  return {
    grossTipsCents: sum(tips, (r) => r.amountCents),
    grossSubscriptionsCents: sum(subs, (r) => r.amountCents),
    grossCents, platformCutCents, netCents,
    // netCents is the CAF 80% before WHOP merchant fees, never a
    // promise of the after-fee Whop balance.
    beforeWhopFeesCents: netCents,
    withdrawnCents, withdrawalPendingCents,
    netWithdrawableCents, availableCents,
    pendingCents: Math.max(0, netWithdrawableCents - availableCents),
    tipCount: tips.length, subscriptionCount: subs.length,
  };
}

export async function listWithdrawals(userId) {
  await ensurePayoutTable();
  return db.$queryRawUnsafe(
    `SELECT "id","amountCents","currency","status","mock","whopRef","createdAt","updatedAt"
     FROM "PayoutRequest" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 50`, userId);
}

export async function earningsFor(user) {
  // Settle any Whop-paid rows whose webhook never arrived first.
  await reconcilePendingForRecipient(user).catch(() => {});
  const [rows, withdrawals, pendingTips] = await Promise.all([
    db.paymentLedger.findMany({ where: { recipientUserId: user.id }, orderBy: { createdAt: 'desc' }, take: 500 }).catch(() => []),
    listWithdrawals(user.id).catch(() => []),
    db.tip.findMany({ where: { recipientUserId: user.id, status: 'PENDING_PAYMENT' }, take: 100 }).catch(() => []),
  ]);
  const state = payoutState(user);
  const summary = summarizeEarnings(rows, withdrawals, state);
  // Tips at Whop checkout, not settled yet: shown so Withdraw can say why $0.
  summary.pendingPaymentCents = pendingTips.reduce((a, t) => a + (t.netCents || 0), 0);
  summary.pendingPaymentCount = pendingTips.length;
  // Actual after-fee balance from Whop, when the subaccount exists
  // and Whop answers. Null = not available yet; UI must then label
  // local amounts as before WHOP merchant fees only.
  summary.whopBalance = state.subaccountId
    ? await getWhopAccountBalance(state.subaccountId).catch(() => null) : null;
  if (summary.whopBalance) {
    summary.availableCents = summary.whopBalance.availableCents;
    summary.pendingCents = summary.whopBalance.pendingCents + summary.whopBalance.reserveCents;
  }
  return { state, summary, withdrawals };
}

// First tip/subscription received (or Withdraw tap) flips the CAF into
// onboarding-pending. Signup/become-CAF never call this.
export async function triggerLazyOnboarding(caf, trigger) {
  try {
    if (!caf || caf.role !== 'CAF' || caf.placeholder) return null;
    const state = payoutState(caf);
    // Withdraw/setup taps always mint a fresh Whop-hosted link (links
    // expire); earning triggers only start onboarding once.
    const wantsLink = trigger === 'withdraw' || trigger === 'setup-payouts';
    if (!wantsLink && (state.payoutReady || state.onboardingStarted)) return state;
    const next = await ensureLazySubaccount(caf, trigger);
    const data = { kycStatus: next.kycStatus };
    if (next.subaccountId) data.whopSubaccountId = next.subaccountId;
    await db.user.update({ where: { id: caf.id }, data }).catch(() => {});
    return next;
  } catch { return null; }
}

export async function createWithdrawal(user, amountCents) {
  await ensurePayoutTable();
  const { summary, state } = await earningsFor(user);
  const amount = amountCents == null ? summary.netWithdrawableCents : Math.round(Number(amountCents));
  if (!amount || amount <= 0) return { error: 'Nothing to withdraw yet — earnings appear here after a tip or subscription.', status: 400 };
  if (amount > summary.netWithdrawableCents) return { error: 'Amount is more than your 80% balance before WHOP merchant fees. Whop shows the after-fee amount available to withdraw.', status: 400 };
  const setup = await triggerLazyOnboarding(user, 'withdraw');
  const fresh = await db.user.findUnique({ where: { id: user.id } }).catch(() => user);
  const result = setup && setup.onboardingUrl
    ? { ok: true, mock: false, status: 'PAYOUT_PORTAL', amountCents: amount,
        onboardingUrl: setup.onboardingUrl, subaccountId: setup.subaccountId,
        message: 'Continue on Whop to withdraw from your Whop balance. Identity and payout-method details are entered on Whop, never in cuteyea.' }
    : setup && setup.mock
      ? { ok: false, mock: true, whopBlocked: !!setup.whopBlocked, reason: setup.reason || null,
          status: 'PENDING_PAYOUT_SETUP', amountCents: amount, onboardingUrl: null, message: setup.message }
      : await requestWithdrawal({ user: fresh || user, amountCents: amount });
  const id = crypto.randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO "PayoutRequest" ("id","userId","handle","amountCents","status","mock")
     VALUES ($1,$2,$3,$4,$5,$6)`,
    id, user.id, user.handle, amount, result.status || 'PENDING_PAYOUT_SETUP', result.mock !== false);
  const after = await earningsFor(fresh || user);
  return {
    ok: true, mock: result.mock !== false, withdrawalId: id, amountCents: amount,
    status: result.status || 'PENDING_PAYOUT_SETUP', message: result.message,
    onboardingUrl: result.onboardingUrl || null,
    whopBlocked: !!result.whopBlocked, reason: result.reason || null,
    payoutSetupRequired: !after.state.payoutReady, ...after,
  };
}
