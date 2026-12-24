// Whop for Platforms adapter — lazy subaccounts, direct charges with a
// 20% application fee, hosted payout portal, signed webhooks.
// (Wired Dec 21 2026 against docs.whop.com Current API.)
//
// Flow: a CAF signs up with NO payout form and NO subaccount. The
// subaccount is created lazily on the first tip/subscription checkout
// attempt or Withdraw/Set-up-payouts tap. Tip/subscription money is a
// Whop direct charge on the CAF's subaccount: we create a checkout
// configuration (variant.application_fee_amount = 20% platform cut) and
// return its purchase_url; the payer pays on Whop, never in cuteyea.
// Nothing is marked paid/active locally until a signature-verified
// payment.succeeded webhook arrives (see api/webhooks/whop).
// Withdrawal is Whop-hosted: an account link (use_case=payouts_portal)
// covers KYC, payout methods and withdrawing the subaccount balance.
//
// Gating: real calls happen only when WHOP_API_KEY is set in the server
// env (Render). WHOP_ENV=production|live -> api.whop.com, anything else
// (incl. unset) -> sandbox-api.whop.com. If env is absent, callers get a
// clearly labelled mock result (mock:true) for demo mode. If Whop is
// configured but rejects/blocks a call, callers get mock:true PLUS
// whopBlocked+reason — and must grant NOTHING (no paid/active state, no
// ledger earnings, no priority/DM unlock): a blocked production checkout
// is a failed checkout, never a free subscription. Keys/secrets are
// read from env only, never logged.
import crypto from 'crypto';

export const PLATFORM_CUT_PERCENT = 20;
export const MIN_TIP_CENTS = 200;
export const MAX_TIP_CENTS = 50000;
// Approved Dec 21: fixed 20% — an old env value must not silently change it.
const cutPercent = () => PLATFORM_CUT_PERCENT;
export const platformCutCentsFor = (amountCents) =>
  Math.round((Number(amountCents) || 0) * cutPercent() / 100);

const apiKey = () => process.env.WHOP_API_KEY || '';
export const whopConfigured = () => !!apiKey();
export const whopMode = () => {
  if (!apiKey()) return 'mock';
  return /^(production|live|prod)$/i.test(process.env.WHOP_ENV || '') ? 'production' : 'sandbox';
};
export const whopApiBase = () =>
  whopMode() === 'production' ? 'https://api.whop.com/api/v1' : 'https://sandbox-api.whop.com/api/v1';
// Pinned dated API version (docs: send Api-Version-Date on every request
// when calling without the SDK). Overridable if Whop moves the shapes.
const apiVersionDate = () => process.env.WHOP_API_VERSION_DATE || '2026-08-21-1';
export const isMockSubaccount = (id) => !id || String(id).startsWith('mock_sub_');
const isWhopAccountId = (id) => /^biz_/.test(String(id || ''));
// Reserved/example domains can never receive mail. Whop rejects
// subaccount creation for them ("The email you provided does not
// accept incoming mail") — the Dec 24 QA tip/subscription failures:
// the RECIPIENT CAF's example.com email, not the payer's (a Guest tip
// failed identically). Catch it before Whop with a clear reason.
export function isUndeliverableEmail(email) {
  const domain = String(email || '').trim().toLowerCase().split('@').pop() || '';
  return !domain || domain === 'localhost' || domain.startsWith('example.')
    || /\.(example|test|invalid|localhost)$/.test(domain)
    || ['example.com', 'example.org', 'example.net'].includes(domain);
}
export const PAYOUT_EMAIL_REASON = 'CAF payout email cannot receive mail — this CAF must update their account email before they can receive tips or subscriptions.';
export const isPayoutEmailBlock = (reason) => /payout email cannot receive mail|does not accept incoming mail/i.test(String(reason || ''));

// Public site origin for Whop return/redirect URLs. Canonical domain is
// cuteyea.com; a stale onrender APP_URL must not leak into Whop either.
export function publicSiteUrl() {
  const v = (process.env.APP_URL || process.env.SITE_URL || '').replace(/\/+$/, '');
  if (/^https:\/\//.test(v) && !/cute-affections(-web)?\.onrender\.com/.test(v)) return v;
  return 'https://cuteyea.com';
}

class WhopError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
// Sanitized, secret-free reason string safe to surface/log.
const blockReason = (e) => {
  const status = e?.status ? `HTTP ${e.status}` : 'network/timeout';
  const msg = String(e?.message || 'Whop request failed').replace(/\s+/g, ' ').slice(0, 180);
  return `Whop ${status}: ${msg}`;
};

async function whopFetch(path, { method = 'POST', body, idempotencyKey, timeoutMs = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${whopApiBase()}${path}`, {
      method,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${apiKey()}`,
        'Content-Type': 'application/json',
        'Api-Version-Date': apiVersionDate(),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body == null ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || data?.message || data?.error || res.statusText || 'request rejected';
      throw new WhopError(res.status, String(msg));
    }
    return data;
  } catch (e) {
    if (e instanceof WhopError) throw e;
    throw new WhopError(0, e?.name === 'AbortError' ? 'request timed out' : 'request failed');
  } finally {
    clearTimeout(timer);
  }
}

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

const mockOnboarding = (state, trigger, extra = {}) => ({
  ...state, subaccountId: state.subaccountId || null, mock: true,
  kycStatus: state.payoutReady ? state.kycStatus : 'PENDING_OWNER_VERIFICATION',
  onboardingStarted: true, onboardingUrl: null, trigger,
  message: 'Payout setup opens through Whop once the owner payout verification and Whop API credentials are in place. No bank, PayPal or card details are entered in cuteyea.',
  ...extra,
});

// Create (idempotently, on email+external_id) the CAF's Whop subaccount
// if needed, then mint a fresh hosted link: payouts_portal for
// withdraw/setup (covers KYC + payout methods + withdraw), otherwise
// account_onboarding. Returns onboardingUrl for the browser to open.
// Whop rejection -> labelled mock fallback, subaccountId preserved if
// the account itself was created before the block.
export async function ensureLazySubaccount(user, trigger = 'withdraw') {
  const state = payoutState(user);
  if (whopMode() === 'mock') return mockOnboarding(state, trigger);
  let subaccountId = isWhopAccountId(state.subaccountId) ? state.subaccountId : null;
  try {
    if (!subaccountId) {
      if (!user?.email || isUndeliverableEmail(user.email)) throw new WhopError(400, PAYOUT_EMAIL_REASON);
      const account = await whopFetch('/accounts', {
        body: {
          email: user.email,
          title: user.displayName || user.handle || undefined,
          external_id: `cuteyea:${user.id}`,
          metadata: { cuteyea_user_id: String(user.id), cuteyea_handle: String(user.handle || '') },
        },
        idempotencyKey: `cuteyea-account-${user.id}`,
      });
      subaccountId = account?.id || account?.account?.id || null;
      if (!isWhopAccountId(subaccountId)) throw new WhopError(502, 'Whop account create returned no biz_ id');
    }
    const useCase = trigger === 'withdraw' || trigger === 'setup-payouts' ? 'payouts_portal' : 'account_onboarding';
    const link = await whopFetch('/account_links', {
      body: {
        account_id: subaccountId,
        use_case: useCase,
        return_url: `${publicSiteUrl()}/#/subscriptions`,
        refresh_url: `${publicSiteUrl()}/#/subscriptions`,
      },
    });
    const onboardingUrl = link?.url || null;
    if (!onboardingUrl) throw new WhopError(502, 'Whop account link returned no url');
    return {
      ...state, mock: false, subaccountId, onboardingUrl, trigger,
      kycStatus: state.payoutReady ? state.kycStatus : 'ONBOARDING_PENDING',
      onboardingStarted: true,
      message: useCase === 'payouts_portal'
        ? 'Continue on Whop to verify your identity, add a payout method and withdraw. Bank, PayPal or card details are entered on Whop, never in cuteyea.'
        : 'Continue on Whop to verify your identity for payouts. Details are entered on Whop, never in cuteyea.',
    };
  } catch (e) {
    return mockOnboarding({ ...state, subaccountId }, trigger, {
      whopBlocked: true,
      reason: blockReason(e),
      message: `Whop payout setup is unavailable right now (${blockReason(e)}). This is recorded as mock — no real payout setup happened and no bank, PayPal or card details are entered in cuteyea.`,
    });
  }
}

// Back-compat name; no longer called at signup/become-CAF.
export const createSubaccount = (user) => ensureLazySubaccount(user, 'legacy');

export async function createPayoutSetup(user) {
  return ensureLazySubaccount(user, 'withdraw');
}

// Withdrawal is Whop-hosted (direct-charge money already sits in the
// CAF subaccount balance): hand back a fresh payouts_portal link.
// Mock/blocked -> pending-setup record, no real money claim.
export async function requestWithdrawal({ user, amountCents }) {
  const state = payoutState(user);
  if (whopMode() === 'mock') {
    return {
      ok: false, mock: true, status: 'PENDING_PAYOUT_SETUP', amountCents, onboardingUrl: null,
      message: 'Withdrawal recorded as pending payout setup (mock — no real money moves yet).',
    };
  }
  const setup = await ensureLazySubaccount(user, 'withdraw');
  if (setup.mock || !setup.onboardingUrl) {
    return {
      ok: false, mock: true, whopBlocked: !!setup.whopBlocked, reason: setup.reason || null,
      status: 'PENDING_PAYOUT_SETUP', amountCents, onboardingUrl: null,
      subaccountId: setup.subaccountId || state.subaccountId || null,
      message: setup.message,
    };
  }
  return {
    ok: true, mock: false, status: 'PAYOUT_PORTAL', amountCents,
    onboardingUrl: setup.onboardingUrl, subaccountId: setup.subaccountId,
    message: 'Continue on Whop to withdraw from your Whop balance. Identity and payout-method details are entered on Whop, never in cuteyea.',
  };
}

// Inline-variant checkout payload (pure, unit-tested). Amounts are major
// units (dollars) per Whop docs; application_fee_amount is the 20% cut
// and must be positive and less than the total.
export function checkoutReturnUrl(returnPath) {
  const allowed = /^#\/(chat\?payment=(tip|subscription)|subscriptions|u\/[A-Za-z0-9_.-]+)$/;
  return `${publicSiteUrl()}/${allowed.test(String(returnPath||'')) ? returnPath : '#/subscriptions'}`;
}
export function checkoutPayload({ subaccountId, kind, amountCents, platformCutCents, metadata, title, description, productId, returnPath }) {
  const dollars = (c) => Math.round(Number(c) || 0) / 100;
  // Renewal dynamic plans REQUIRE product details (production 400
  // "In order to create a renewal plan, you must pass in product
  // details", verified Dec 22 2026): title/description on the variant
  // plus product_id from ensureSubscriptionProduct when available.
  const details = {
    ...(title ? { title: String(title).slice(0, 80) } : {}),
    ...(description ? { description: String(description).slice(0, 1000) } : {}),
    ...(productId ? { product_id: productId } : {}),
  };
  const variant = kind === 'subscription'
    ? {
        ...details,
        billing_type: 'renewal', billing_period: 30, currency: 'usd',
        initial_price: 0, renewal_price: dollars(amountCents),
        application_fee_amount: dollars(platformCutCents),
      }
    : {
        ...details,
        billing_type: 'one_time', currency: 'usd',
        initial_price: dollars(amountCents),
        application_fee_amount: dollars(platformCutCents),
      };
  return {
    account_id: subaccountId,
    mode: 'payment',
    redirect_url: checkoutReturnUrl(returnPath),
    metadata,
    variant,
  };
}

// One Whop product per CAF for their subscription (external_identifier
// upserts, so repeat attempts reuse it). Best-effort: if product
// creation is rejected, checkout still attempts with variant
// title/description as the product details.
async function ensureSubscriptionProduct(recipient, subaccountId) {
  try {
    const product = await whopFetch('/products', {
      body: {
        account_id: subaccountId,
        title: `Cuteyea subscription — @${recipient.handle || 'caf'}`.slice(0, 80),
        external_identifier: `cuteyea-sub-${recipient.id}`,
        description: 'Monthly platonic companionship subscription on cuteyea.com — diary DM and priority pairing while active. Cancel anytime.',
      },
      idempotencyKey: `cuteyea-product-${recipient.id}`,
    });
    const id = product?.id || product?.product?.id || null;
    return /^prod_/.test(String(id || '')) ? id : null;
  } catch { return null; }
}

async function createCheckout({ recipient, kind, amountCents, metadata, idempotencyKey, returnPath }) {
  const platformCutCents = platformCutCentsFor(amountCents);
  const netCents = amountCents - platformCutCents;
  const setup = await ensureLazySubaccount(recipient, kind === 'tip' ? 'first-tip' : 'first-subscription');
  if (setup.mock || !isWhopAccountId(setup.subaccountId)) {
    return {
      mock: true, whopBlocked: !!setup.whopBlocked, reason: setup.reason || null,
      checkoutUrl: null, checkoutId: null, amountCents, platformCutCents, netCents,
      recipientSubaccountId: setup.subaccountId || null,
    };
  }
  try {
    const productId = kind === 'subscription'
      ? await ensureSubscriptionProduct(recipient, setup.subaccountId) : null;
    const checkout = await whopFetch('/checkout_configurations', {
      body: checkoutPayload({
        subaccountId: setup.subaccountId, kind, amountCents, platformCutCents, productId,
        title: kind === 'subscription'
          ? `Cuteyea subscription — @${recipient.handle || 'caf'}`
          : `Tip for @${recipient.handle || 'caf'} on Cuteyea`,
        description: kind === 'subscription'
          ? 'Monthly platonic companionship subscription on cuteyea.com — diary DM and priority pairing while active. Cancel anytime.'
          : 'One-time tip for a registered Cute Affection Friend on cuteyea.com.',
        returnPath,
        metadata: { ...metadata, amount_cents: String(amountCents), platform_cut_cents: String(platformCutCents) },
      }),
      idempotencyKey,
    });
    const checkoutUrl = checkout?.purchase_url || null;
    if (!checkoutUrl) throw new WhopError(502, 'Whop checkout returned no purchase_url');
    return {
      mock: false, checkoutUrl, checkoutId: checkout.id || null,
      amountCents, platformCutCents, netCents, recipientSubaccountId: setup.subaccountId,
    };
  } catch (e) {
    return {
      mock: true, whopBlocked: true, reason: blockReason(e),
      checkoutUrl: null, checkoutId: null, amountCents, platformCutCents, netCents,
      recipientSubaccountId: setup.subaccountId,
    };
  }
}

export async function createSubscription({ client, caf, priceCents: offered, referenceId, idempotencyKey, returnPath }) {
  const priceCents = offered ?? caf.priceCents;
  const platformCutCents = platformCutCentsFor(priceCents);
  if (whopMode() === 'mock') {
    return {
      subscriptionId: `mock_subscr_${client.handle}_${caf.handle}_${Date.now()}`,
      priceCents, platformCutCents, netCents: priceCents - platformCutCents,
      checkoutUrl: null, checkoutId: null, mock: true,
    };
  }
  const r = await createCheckout({
    recipient: caf, kind: 'subscription', amountCents: priceCents, idempotencyKey, returnPath,
    metadata: {
      cuteyea_kind: 'subscription',
      cuteyea_subscription_id: String(referenceId || ''),
      recipient_user_id: String(caf.id), recipient_handle: String(caf.handle || ''),
    },
  });
  return {
    subscriptionId: r.checkoutId || `mock_subscr_${client.handle}_${caf.handle}_${Date.now()}`,
    priceCents, platformCutCents: r.platformCutCents, netCents: r.netCents,
    checkoutUrl: r.checkoutUrl, checkoutId: r.checkoutId,
    recipientSubaccountId: r.recipientSubaccountId,
    mock: r.mock, whopBlocked: !!r.whopBlocked, reason: r.reason || null,
  };
}

export async function cancelSubscription(sub) {
  const membershipId = sub?.whopSubscriptionId || sub?.subscriptionId || null;
  if (whopMode() === 'mock' || !/^mem_/.test(String(membershipId || ''))) {
    return { ok: true, mock: whopMode() === 'mock' };
  }
  try {
    await whopFetch(`/memberships/${encodeURIComponent(membershipId)}`, {
      method: 'PATCH', body: { cancel_at_period_end: true },
    });
    return { ok: true, mock: false };
  } catch (e) {
    return { ok: false, mock: false, whopBlocked: true, reason: blockReason(e) };
  }
}

export async function createTip({ recipient, amountCents, referenceId, idempotencyKey, returnPath }) {
  const platformCutCents = platformCutCentsFor(amountCents);
  const netCents = amountCents - platformCutCents;
  if (whopMode() === 'mock') {
    return {
      tipId: `mock_tip_${Date.now()}`, amountCents, platformCutCents, netCents,
      recipientSubaccountId: isMockSubaccount(recipient.whopSubaccountId) ? null : recipient.whopSubaccountId,
      checkoutUrl: null, checkoutId: null, mock: true,
    };
  }
  const r = await createCheckout({
    recipient, kind: 'tip', amountCents, idempotencyKey, returnPath,
    // Privacy: no payer label/id/handle in Whop metadata — the CAF's
    // Whop dashboard must never reveal who tipped, only amount/time.
    metadata: {
      cuteyea_kind: 'tip',
      cuteyea_tip_id: String(referenceId || ''),
      recipient_user_id: String(recipient.id), recipient_handle: String(recipient.handle || ''),
    },
  });
  return {
    tipId: r.checkoutId || `mock_tip_${Date.now()}`,
    amountCents, platformCutCents: r.platformCutCents, netCents: r.netCents,
    recipientSubaccountId: r.recipientSubaccountId,
    checkoutUrl: r.checkoutUrl, checkoutId: r.checkoutId,
    mock: r.mock, whopBlocked: !!r.whopBlocked, reason: r.reason || null,
  };
}

// Whop webhooks use Standard Webhooks: HMAC-SHA256 over
// "{webhook-id}.{webhook-timestamp}.{raw body}", key = UTF-8 bytes of
// the whole ws_ secret (prefix included, NOT base64-decoded), header
// "webhook-signature: v1,<base64>". Reject unsigned, stale (>5 min) or
// mismatched deliveries. Raw body bytes are required.
export function verifyWhopWebhook({ rawBody, id, timestamp, signature, secret, nowSeconds } = {}) {
  const key = secret ?? process.env.WHOP_WEBHOOK_SECRET ?? '';
  if (!key) return { ok: false, reason: 'WHOP_WEBHOOK_SECRET not configured' };
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing webhook signature headers' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'invalid webhook timestamp' };
  const now = nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > 300) return { ok: false, reason: 'webhook timestamp outside 5 minute window' };
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8');
  const expected = crypto.createHmac('sha256', String(key))
    .update(`${id}.${timestamp}.`, 'utf8').update(body).digest();
  const ok = String(signature).split(' ').some((entry) => {
    const [version, sig] = entry.split(',');
    if (version !== 'v1' || !sig) return false;
    const received = Buffer.from(sig, 'base64');
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
  });
  return ok ? { ok: true } : { ok: false, reason: 'webhook signature mismatch' };
}

// Admin refund/release (Dec 22 2026): full refund to the payer via
// Whop POST /payments/{pay_id}/refund (docs.whop.com refunds guide;
// permission payment:manage). Omit partial_amount = full remaining.
// Never call with a checkout (ch_) or membership (mem_) id.
export async function refundWhopPayment({ paymentId, idempotencyKey } = {}) {
  if (!/^pay_/.test(String(paymentId || ''))) {
    return { ok: false, mock: false, reason: 'No Whop payment id (pay_) on this record — it has not settled, so there is nothing to refund yet.' };
  }
  if (whopMode() === 'mock') return { ok: true, mock: true, paymentId };
  try {
    const data = await whopFetch(`/payments/${encodeURIComponent(paymentId)}/refund`, {
      body: {}, idempotencyKey: idempotencyKey || `cuteyea-refund-${paymentId}`,
      timeoutMs: 20000,
    });
    console.log('[whop-refund] ok', String(paymentId).slice(-6),
      'status=' + (data?.status || ''), 'substatus=' + (data?.substatus || ''),
      'refunded=' + JSON.stringify(data?.refunded_amount ?? null));
    return { ok: true, mock: false, paymentId, refundedAmount: data?.refunded_amount ?? null, status: data?.status || null };
  } catch (e) {
    console.error('[whop-refund] failed', String(paymentId).slice(-6), blockReason(e));
    return { ok: false, mock: false, whopBlocked: true, reason: blockReason(e) };
  }
}
// Plain-language explanation for a failed refund (Dec 22 2026, $1
// Host tip): direct charges make the CAF subaccount responsible for
// refunds, and Whop refunds the FULL gross from that subaccount's
// AVAILABLE balance. A same-day payment may still be settling (card
// settlement can take days, up to 14 business days per Whop docs),
// and Whop fees + the 20% application fee mean the subaccount
// balance is below gross even after settlement — so a lone small
// payment can never cover its own full refund until more settled
// funds arrive or the balance is topped up in Whop. Pure/tested.
export function refundFailureExplanation(reason = '') {
  if (!/enough funds available|insufficient/i.test(String(reason))) return '';
  return 'This is a direct charge, so Whop takes the full refund amount from the CAF subaccount available balance — not from the platform account. That balance is below the full amount right now: a recent payment may still be settling (Whop card settlement can take several business days), and Whop fees plus the 20% platform cut leave the subaccount below the gross amount. Wait for funds to become available, or top up that subaccount balance in Whop (Dashboard > Balances > Top up), then refund again. No money moved and no local change was made.';
}
// Read one Whop payment back (refund pre-check / status). Sanitized
// failure only; never throws.
export async function getWhopPayment(paymentId) {
  if (!/^pay_/.test(String(paymentId || '')) || whopMode() === 'mock') {
    return { ok: false, reason: 'no pay_ id or mock mode' };
  }
  try {
    const data = await whopFetch(`/payments/${encodeURIComponent(paymentId)}`, { method: 'GET' });
    const payment = data?.data || data;
    console.log('[whop-payment] read', String(paymentId).slice(-6),
      'status=' + (payment?.status || ''), 'substatus=' + (payment?.substatus || ''),
      'refunded=' + JSON.stringify(payment?.refunded_amount ?? null));
    return { ok: true, payment };
  } catch (e) {
    console.error('[whop-payment] read failed', String(paymentId).slice(-6), blockReason(e));
    return { ok: false, reason: blockReason(e) };
  }
}
// Cumulative refunded cents on a Whop payment (Money object or number).
export function whopRefundedCents(p = {}) {
  const v = p?.refunded_amount;
  if (v == null) return 0;
  const n = typeof v === 'object' ? Number(v.amount) : Number(v);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) : 0;
}
export const isWhopPaymentId = (id) => /^pay_/.test(String(id || ''));

export function classifyWhopEvent(event = {}) {
  const type = String(event.type || event.event || '');
  if (/refund\.(created|updated)|refund_/i.test(type)) return 'REFUND';
  if (/payment\.succeeded|payment_succeeded/i.test(type)) return 'PAYMENT_SUCCEEDED';
  if (/membership.*(cancel|expired|invalid)|subscription.*(cancel|expired|past_due)/i.test(type)) return 'SUBSCRIPTION_ENDED';
  if (/membership|subscription/i.test(type)) return 'SUBSCRIPTION_ACTIVE';
  if (/payout|withdrawal|transfer/i.test(type)) return 'PAYOUT_UPDATE';
  if (/kyc|identity|verification/i.test(type)) return 'KYC_UPDATE';
  if (/payment|charge|tip/i.test(type)) return 'PAYMENT';
  return 'UNKNOWN';
}

// --- Payment reconciliation (Dec 22 2026) ---
// Direct charges land on the CAF subaccount, so a platform webhook
// without child_resource_events=true never sees payment.succeeded
// (the $1 Host tip charged but stayed PENDING_PAYMENT). Reconciliation
// reads the subaccount's payments back from Whop and settles matches;
// ensureWhopWebhookChildEvents repairs the webhook for future events.
const moneyCents = (v) => {
  if (v == null) return null;
  const n = typeof v === 'object' ? Number(v.amount) : Number(v);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) : null;
};
export function whopPaymentAmountCents(p = {}) {
  return moneyCents(p.total) ?? moneyCents(p.subtotal) ?? moneyCents(p.amount_charged) ?? moneyCents(p.amount);
}
export function whopPaymentMetadata(p = {}) {
  return p.metadata || p.checkout_configuration?.metadata || {};
}
export function isWhopPaymentSucceeded(p = {}) {
  const status = String(p.status || '').toLowerCase();
  const sub = String(p.substatus || '').toLowerCase();
  if (/refund|fail|cancel|void|dispute/.test(sub) || /refund|void/.test(status)) return false;
  return status === 'paid' || sub === 'succeeded';
}
// Pure matcher (unit-tested): a Whop payment settles a pending local
// row only on exact metadata reference or checkout id, exact amount,
// and succeeded state. Account must match when both sides name it.
export function whopPaymentMatches(p, { kind, referenceId, checkoutId, amountCents, accountId } = {}) {
  if (!p || !isWhopPaymentSucceeded(p) || !/^pay_/.test(String(p.id || ''))) return false;
  if (accountId && p.account_id && String(p.account_id) !== String(accountId)) return false;
  if (amountCents != null && whopPaymentAmountCents(p) !== Number(amountCents)) return false;
  const meta = whopPaymentMetadata(p);
  const metaRef = kind === 'tip' ? meta.cuteyea_tip_id : meta.cuteyea_subscription_id;
  if (referenceId && metaRef && String(metaRef) === String(referenceId)) return true;
  const pCheckout = p.checkout_configuration_id || p.checkout_configuration?.id || null;
  return !!(checkoutId && pCheckout && String(pCheckout) === String(checkoutId));
}
export async function listWhopPayments(accountId) {
  if (whopMode() === 'mock' || !isWhopAccountId(accountId)) return [];
  const data = await whopFetch(`/payments?account_id=${encodeURIComponent(accountId)}`, { method: 'GET' });
  return Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
}
// Whop balance after merchant fees (Dec 23 2026). Local netCents is
// only the CAF 80% before WHOP merchant fees; the actual amount in
// the CAF subaccount is available + pending + reserve as Whop
// reports it. Parser accepts current /accounts balances[].breakdown
// and legacy ledger_accounts balances[] shapes. Pure/tested; only
// balance numbers leave this module, never raw account data.
export function whopBalanceCents(data = {}) {
  const root = data?.data || data || {};
  const rows = Array.isArray(root.balances) ? root.balances : [];
  const row = rows.find((b) => /^(usd|us dollar)/i.test(String(b?.currency || b?.currency_code || '')))
    || rows.find((b) => b?.breakdown) || rows[0] || null;
  const cents = (v) => {
    if (v == null) return null;
    const n = typeof v === 'object' ? Number(v.amount) : Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  let availableCents = null, pendingCents = null, reserveCents = null, totalCents = null;
  if (row?.breakdown) {
    availableCents = cents(row.breakdown.available);
    pendingCents = cents(row.breakdown.pending ?? row.breakdown.in_transit);
    reserveCents = cents(row.breakdown.reserve) ?? 0;
    totalCents = cents(row.balance);
  } else if (row) {
    // Legacy ledger shape: balance = available, plus pending/reserve.
    availableCents = cents(row.balance);
    pendingCents = cents(row.pending_balance);
    reserveCents = cents(row.reserve_balance) ?? 0;
  } else if (root.treasury_balance) {
    availableCents = cents(root.treasury_balance.balance);
    pendingCents = cents(root.treasury_balance.pending_balance);
    reserveCents = cents(root.treasury_balance.reserve_balance) ?? 0;
  }
  if (availableCents == null && pendingCents == null) return null;
  availableCents = availableCents ?? 0;
  pendingCents = pendingCents ?? 0;
  const afterFeesCents = totalCents != null && totalCents >= availableCents + pendingCents
    ? totalCents : availableCents + pendingCents + reserveCents;
  return { availableCents, pendingCents, reserveCents, afterFeesCents, currency: 'USD' };
}
export async function getWhopAccountBalance(accountId) {
  if (whopMode() === 'mock' || !isWhopAccountId(accountId)) return null;
  try {
    const data = await whopFetch(`/accounts/${encodeURIComponent(accountId)}`, { method: 'GET', timeoutMs: 8000 });
    return whopBalanceCents(data);
  } catch { return null; }
}
let webhookRepair = null;
export function ensureWhopWebhookChildEvents() {
  if (whopMode() === 'mock') return Promise.resolve({ ok: false, reason: 'mock' });
  if (!webhookRepair) {
    webhookRepair = (async () => {
      const data = await whopFetch('/webhooks', { method: 'GET' });
      const hooks = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
      const ours = hooks.filter((h) => String(h.url || '').includes('/api/webhooks/whop'));
      let repaired = 0;
      for (const h of ours) {
        if (h.child_resource_events === true && h.enabled !== false) continue;
        await whopFetch(`/webhooks/${encodeURIComponent(h.id)}`, {
          method: 'PATCH',
          body: { child_resource_events: true, enabled: true, api_version_date: apiVersionDate() },
        });
        repaired += 1;
      }
      return { ok: true, found: ours.length, repaired };
    })().catch((e) => { webhookRepair = null; return { ok: false, reason: blockReason(e) }; });
  }
  return webhookRepair;
}
