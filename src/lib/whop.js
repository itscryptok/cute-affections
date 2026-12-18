// Whop adapter interface. Mock implementation runs with no keys.
// Live/sandbox: set WHOP_API_KEY + WHOP_COMPANY_ID + WHOP_ENV=sandbox in env,
// then implement the fetch calls against Whop for Platforms API
// (create subaccount, hosted KYC link, checkout config with application fee,
// webhook verification). No credentials are ever hardcoded.
const cutPercent = () => Number(process.env.PLATFORM_CUT_PERCENT || 30);
export const whopMode = () => (process.env.WHOP_API_KEY ? (process.env.WHOP_ENV || 'sandbox') : 'mock');
export async function createSubaccount(user) {
  if (whopMode() === 'mock') return { subaccountId: `mock_sub_${user.handle}`, kycStatus: 'MOCK_VERIFIED', kycUrl: null };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement createSubaccount() in src/lib/whop.js');
}
export async function createSubscription({ client, caf, priceCents: offered }) {
  const priceCents = offered ?? caf.priceCents;
  const platformCutCents = Math.round(priceCents * cutPercent() / 100);
  if (whopMode() === 'mock') return { subscriptionId: `mock_subscr_${client.handle}_${caf.handle}_${Date.now()}`, priceCents, platformCutCents, checkoutUrl: null };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement createSubscription() in src/lib/whop.js');
}
export async function cancelSubscription(sub) {
  if (whopMode() === 'mock') return { ok: true };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement cancelSubscription() in src/lib/whop.js');
}
export async function createTip({ payerLabel, recipient, amountCents }) {
  const platformCutCents = Math.round(amountCents * cutPercent() / 100);
  const netCents = amountCents - platformCutCents;
  if (whopMode() === 'mock') return { tipId: `mock_tip_${Date.now()}`, amountCents, platformCutCents, netCents,
    recipientSubaccountId: recipient.whopSubaccountId || `mock_sub_${recipient.handle}`, checkoutUrl: null };
  throw new Error('Whop sandbox keys configured but live adapter not wired yet — implement createTip() in src/lib/whop.js');
}
