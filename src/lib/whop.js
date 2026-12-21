// Whop adapter interface — lazy subaccount architecture (Dec 21 2026).
// A CAF signs up and chats with NO payout form and NO subaccount. The
// subaccount/onboarding state is only triggered lazily by the first
// tip/subscription received, or by tapping Withdraw / Set up payouts.
// Mock implementation runs with no keys and moves no real money.
// Live/sandbox: owner must finish Whop payout verification, then set
// WHOP_API_KEY + WHOP_COMPANY_ID + WHOP_ENV + WHOP_WEBHOOK_SECRET in
// Render env (never in chat/code) and wire the fetch calls marked TODO
// against the Whop for Platforms API (create subaccount, hosted KYC /
// payout-method link, checkout with 20% application fee, withdrawals,
// webhook signature verification).
export const PLATFORM_CUT_PERCENT = 20;
// Approved Dec 21: fixed 20% — an old env value must not silently change it.
const cutPercent = () => PLATFORM_CUT_PERCENT;
export const platformCutCentsFor = (amountCents) =>
  Math.round((Number(amountCents) || 0) * cutPercent() / 100);
export const whopMode = () => (process.env.WHOP_API_KEY ? (process.env.WHOP_ENV || 'sandbox') : 'mock');
export const isMockSubaccount = (id) => !id || String(id).startsWith('mock_sub_');

// Payout/onboarding state for a CAF row. Legacy mock_sub_* ids created at
// signup before Dec 21 are treated as "not created yet" — lazy means lazy.
export function payoutState(user) {
  const subaccountId = isMockSubaccount(user?.whopSubaccountId) ? null : user.whopSubaccountId;
  const kyc = user?.kycStatus || 'NOT_STARTED';
  const ready = !!subaccountId && ['VERIFIED', 'PAYOUT_READY'].includes(kyc) && whopMode() !== 'mock';
  return {
    mode: whopMode(),
    mock: whopMode() === 'mock',
    subaccountId,
    kycStatus: ready ? kyc : (kyc === 'MOCK_VERIFIED' ? 'NOT_STARTED' : kyc),
    onboardingStarted: ['ONBOARDING_PENDING', 'PENDING_OWNER_VERIFICATION', 'VERIFIED', 'PAYOUT_READY'].includes(kyc),
    payoutReady: ready,
    cutPercent: cutPercent(),
  };
}

// Trigger lazy onboarding. In mock mode this only records the pending
// state — no Whop account exists and no KYC/bank details are collected
// by cuteyea, ever. Live: TODO create subaccount + hosted onboarding URL.
export async function ensureLazySubaccount(user, trigger = 'withdraw') {
  const state = payoutState(user);
  if (state.payoutReady) return { ...state, onboardingUrl: null, trigger };
  if (whopMode() === 'mock') {
    return {
      ...state, subaccountId: null, kycStatus: 'PENDING_OWNER_VERIFICATION',
      onboardingStarted: true, onboardingUrl: null, trigger,
      message: 'Payout setup opens through Whop once the owner payout verification and Whop API credentials are in place. No bank, PayPal or card details are entered in cuteyea.',
    };
  }
  throw new Error('Whop keys configured but live adapter not wired yet — implement ensureLazySubaccount() in src/lib/whop.js');
}

// Back-compat name; no longer called at signup/become-CAF.
export const createSubaccount = (user) => ensureLazySubaccount(user, 'legacy');

export async function createPayoutSetup(user) {
  return ensureLazySubaccount(user, 'withdraw');
}

export async function requestWithdrawal({ user, amountCents }) {
  const state = payoutState(user);
  if (whopMode() === 'mock' || !state.payoutReady) {
    return {
      ok: false, mock: true, status: 'PENDING_PAYOUT_SETUP', amountCents,
      message: 'Withdrawal recorded as pending payout setup (mock — no real money moves yet).',
    };
  }
  // TODO live: POST Whop withdrawal for the subaccount, return its id/status.
  throw new Error('Whop keys configured but live withdrawal not wired yet — implement requestWithdrawal() in src/lib/whop.js');
}

export async function createSubscription({ client, caf, priceCents: offered }) {
  const priceCents = offered ?? caf.priceCents;
  const platformCutCents = platformCutCentsFor(priceCents);
  if (whopMode() === 'mock') return { subscriptionId: `mock_subscr_${client.handle}_${caf.handle}_${Date.now()}`, priceCents, platformCutCents, netCents: priceCents - platformCutCents, checkoutUrl: null, mock: true };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement createSubscription() in src/lib/whop.js');
}
export async function cancelSubscription(sub) {
  if (whopMode() === 'mock') return { ok: true, mock: true };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement cancelSubscription() in src/lib/whop.js');
}
export async function createTip({ payerLabel, recipient, amountCents }) {
  const platformCutCents = platformCutCentsFor(amountCents);
  const netCents = amountCents - platformCutCents;
  if (whopMode() === 'mock') return { tipId: `mock_tip_${Date.now()}`, amountCents, platformCutCents, netCents,
    recipientSubaccountId: isMockSubaccount(recipient.whopSubaccountId) ? null : recipient.whopSubaccountId,
    checkoutUrl: null, mock: true };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement createTip() in src/lib/whop.js');
}

// Webhook stub: verify + classify only. Live wiring must verify the
// Whop signature with WHOP_WEBHOOK_SECRET before trusting any event,
// then update subscription/ledger/payout state idempotently by event id.
export function verifyWhopWebhook({ signature } = {}) {
  if (whopMode() === 'mock') return { ok: false, mock: true, reason: 'mock mode — no live Whop webhooks accepted' };
  if (!process.env.WHOP_WEBHOOK_SECRET) return { ok: false, reason: 'WHOP_WEBHOOK_SECRET not configured' };
  if (!signature) return { ok: false, reason: 'missing signature' };
  return { ok: false, reason: 'live signature verification not wired yet' };
}
export function classifyWhopEvent(event = {}) {
  const type = String(event.type || event.event || '');
  if (/subscription.*(cancel|expired|past_due)/i.test(type)) return 'SUBSCRIPTION_ENDED';
  if (/subscription/i.test(type)) return 'SUBSCRIPTION_ACTIVE';
  if (/payout|withdrawal/i.test(type)) return 'PAYOUT_UPDATE';
  if (/kyc|identity|verification/i.test(type)) return 'KYC_UPDATE';
  if (/payment|charge|tip/i.test(type)) return 'PAYMENT';
  return 'UNKNOWN';
}
