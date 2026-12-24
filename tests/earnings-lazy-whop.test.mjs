import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeEarnings } from '../src/lib/earnings.js';
import { platformCutCentsFor, payoutState, classifyWhopEvent, PLATFORM_CUT_PERCENT } from '../src/lib/whop.js';

test('platform cut is 20%', () => {
  assert.equal(PLATFORM_CUT_PERCENT, 20);
  assert.equal(platformCutCentsFor(1000), 200);
  assert.equal(platformCutCentsFor(3000), 600);
});
test('legacy mock subaccount counts as not started (lazy)', () => {
  const s = payoutState({ whopSubaccountId: 'mock_sub_x', kycStatus: 'MOCK_VERIFIED' });
  assert.equal(s.subaccountId, null);
  assert.equal(s.kycStatus, 'NOT_STARTED');
  assert.equal(s.payoutReady, false);
});
test('earnings summary gross/cut/net/pending mock', () => {
  const rows = [
    { type: 'TIP', amountCents: 500, platformCutCents: 100, netCents: 400 },
    { type: 'SUBSCRIPTION', amountCents: 3000, platformCutCents: 600, netCents: 2400 },
  ];
  const s = summarizeEarnings(rows, [{ status: 'PENDING_PAYOUT_SETUP', amountCents: 400 }], { mock: true, payoutReady: false });
  assert.equal(s.grossCents, 3500);
  assert.equal(s.platformCutCents, 700);
  assert.equal(s.netCents, 2800);
  assert.equal(s.netWithdrawableCents, 2400);
  assert.equal(s.availableCents, 0);
  assert.equal(s.pendingCents, 2400);
});
test('webhook classification stub', () => {
  assert.equal(classifyWhopEvent({ type: 'subscription.cancelled' }), 'SUBSCRIPTION_ENDED');
  assert.equal(classifyWhopEvent({ type: 'payout.paid' }), 'PAYOUT_UPDATE');
});

import crypto from 'crypto';
import { verifyWhopWebhook, checkoutPayload } from '../src/lib/whop.js';

test('pending live checkout rows are not earnings yet', () => {
  const rows = [
    { type: 'TIP', status: 'PAID', amountCents: 500, platformCutCents: 100, netCents: 400 },
    { type: 'TIP', status: 'PENDING_PAYMENT', amountCents: 2000, platformCutCents: 400, netCents: 1600 },
  ];
  const s = summarizeEarnings(rows, [], { mock: false, payoutReady: false });
  assert.equal(s.grossCents, 500);
  assert.equal(s.tipCount, 1);
});

test('checkout payload: direct charge on subaccount, 20% application fee in dollars', () => {
  const tip = checkoutPayload({ subaccountId: 'biz_x', kind: 'tip', amountCents: 500, platformCutCents: 100, metadata: {} });
  assert.equal(tip.account_id, 'biz_x');
  assert.equal(tip.variant.billing_type, 'one_time');
  assert.equal(tip.variant.initial_price, 5);
  assert.equal(tip.variant.application_fee_amount, 1);
  assert.equal(tip.redirect_url, 'https://cuteyea.com/#/subscriptions');
  const sub = checkoutPayload({ subaccountId: 'biz_x', kind: 'subscription', amountCents: 3000, platformCutCents: 600, metadata: {} });
  assert.equal(sub.variant.billing_type, 'renewal');
  assert.equal(sub.variant.billing_period, 30);
  assert.equal(sub.variant.initial_price, 0);
  assert.equal(sub.variant.renewal_price, 30);
  assert.equal(sub.variant.application_fee_amount, 6);
});

test('webhook signature: valid passes, unsigned/stale/tampered rejected', () => {
  const secret = 'ws_testsecret';
  const id = 'msg_123'; const ts = '1800000000';
  const body = JSON.stringify({ event: 'payment.succeeded', data: {} });
  const sig = crypto.createHmac('sha256', secret).update(`${id}.${ts}.`).update(body).digest('base64');
  const base = { rawBody: body, id, timestamp: ts, secret, nowSeconds: 1800000000 };
  assert.equal(verifyWhopWebhook({ ...base, signature: `v1,${sig}` }).ok, true);
  assert.equal(verifyWhopWebhook({ ...base, signature: undefined }).ok, false);
  assert.equal(verifyWhopWebhook({ ...base, signature: `v1,${sig}`, nowSeconds: 1800001000 }).ok, false);
  assert.equal(verifyWhopWebhook({ ...base, rawBody: body + ' ', signature: `v1,${sig}` }).ok, false);
  assert.equal(verifyWhopWebhook({ ...base, signature: `v1,${sig}`, secret: '' }).ok, false);
});

test('subscription checkout payload carries product details (renewal requirement)', () => {
  const sub = checkoutPayload({ subaccountId: 'biz_x', kind: 'subscription', amountCents: 1000,
    platformCutCents: 200, metadata: {}, title: 'Cuteyea subscription — @qa', description: 'Monthly.', productId: 'prod_x' });
  assert.equal(sub.variant.title, 'Cuteyea subscription — @qa');
  assert.equal(sub.variant.description, 'Monthly.');
  assert.equal(sub.variant.product_id, 'prod_x');
  assert.equal(sub.variant.renewal_price, 10);
  assert.equal(sub.variant.application_fee_amount, 2);
});

test('mock ledger rows are not earnings once Whop is configured', () => {
  const rows = [
    { type: 'TIP', status: 'PAID', mock: true, amountCents: 500, platformCutCents: 100, netCents: 400 },
    { type: 'SUBSCRIPTION', status: 'ACTIVE', mock: false, amountCents: 1000, platformCutCents: 200, netCents: 800 },
  ];
  const live = summarizeEarnings(rows, [], { mock: false, payoutReady: true });
  assert.equal(live.grossCents, 1000);
  assert.equal(live.netWithdrawableCents, 800);
  assert.equal(live.availableCents, 800);
  const demo = summarizeEarnings(rows, [], { mock: true, payoutReady: false });
  assert.equal(demo.grossCents, 1500);
  assert.equal(demo.availableCents, 0);
});

test('Whop-blocked production checkout grants nothing (source guard)', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const tip = read('src/app/api/tip/route.js');
  assert.ok(tip.includes("blocked ? 'FAILED'"));
  assert.ok(tip.includes("{ status: 502 }"));
  const sub = read('src/app/api/subscribe/route.js');
  assert.ok(sub.includes("blocked ? 'FAILED'"));
  assert.ok(sub.includes('dmUnlocked: !!wasActive'));
  const rnd = read('src/app/api/random/route.js');
  assert.ok(rnd.includes("status: 'FAILED'"));
  assert.ok(rnd.includes('if (!blocked) await db.randomMessage.update'));
  const app = read('static/app.js');
  assert.ok(!app.includes('labelled mock'));
  assert.ok(!app.includes('Payments are mock right now'));
});

import { whopPaymentMatches, whopPaymentAmountCents } from '../src/lib/whop.js';
test('reconciliation matcher: succeeded $1 payment settles pending tip by metadata or checkout id', () => {
  const pay = { id: 'pay_abc', account_id: 'biz_host', status: 'paid', substatus: 'succeeded',
    total: { amount: '1.00', currency: 'usd' }, checkout_configuration_id: 'ch_xyz',
    metadata: { cuteyea_kind: 'tip', cuteyea_tip_id: 'tip1' } };
  assert.equal(whopPaymentAmountCents(pay), 100);
  assert.equal(whopPaymentMatches(pay, { kind: 'tip', referenceId: 'tip1', checkoutId: 'ch_xyz', amountCents: 100, accountId: 'biz_host' }), true);
  assert.equal(whopPaymentMatches({ ...pay, metadata: {} }, { kind: 'tip', referenceId: 'tip1', checkoutId: 'ch_xyz', amountCents: 100, accountId: 'biz_host' }), true);
  // Wrong amount / account / reference / refunded never settle.
  assert.equal(whopPaymentMatches(pay, { kind: 'tip', referenceId: 'tip1', amountCents: 500, accountId: 'biz_host' }), false);
  assert.equal(whopPaymentMatches(pay, { kind: 'tip', referenceId: 'tip1', amountCents: 100, accountId: 'biz_other' }), false);
  assert.equal(whopPaymentMatches(pay, { kind: 'tip', referenceId: 'other', checkoutId: 'ch_no', amountCents: 100, accountId: 'biz_host' }), false);
  assert.equal(whopPaymentMatches({ ...pay, substatus: 'refunded' }, { kind: 'tip', referenceId: 'tip1', amountCents: 100, accountId: 'biz_host' }), false);
  assert.equal(whopPaymentMatches({ ...pay, status: 'pending', substatus: 'pending' }, { kind: 'tip', referenceId: 'tip1', amountCents: 100, accountId: 'biz_host' }), false);
});
test('reconciliation wired into earnings + admin, webhook child events repaired (source guard)', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.ok(read('src/lib/earnings.js').includes('reconcilePendingForRecipient(user)'));
  assert.ok(read('src/app/api/addy/data/route.js').includes('reconcileAllPending()'));
  assert.ok(read('src/lib/whop.js').includes('child_resource_events: true'));
  assert.ok(read('src/app/api/webhooks/whop/route.js').includes('checkout_configuration?.metadata'));
});

import { MIN_TIP_CENTS, MAX_TIP_CENTS, whopBalanceCents } from '../src/lib/whop.js';
test('$2 minimum tip + 80% before WHOP merchant fees display (Dec 23)', async () => {
  assert.equal(MIN_TIP_CENTS, 200);
  assert.equal(MAX_TIP_CENTS, 50000);
  const { readFileSync } = await import('node:fs');
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const route = read('src/app/api/tip/route.js');
  assert.ok(route.includes('amt < MIN_TIP_CENTS'));
  assert.ok(route.includes("'Tip must be between $2 and $500.'"));
  const app = read('static/app.js');
  assert.ok(app.includes('Your 80% before WHOP merchant fees'));
  assert.ok(app.includes('Whop balance after WHOP merchant fees'));
  assert.ok(app.includes('min="2" max="500"'));
  assert.ok(app.includes('amount < 200'));
  assert.ok(!app.includes('Net withdrawable'));
  assert.ok(read('src/components/random-ui.js').includes('min="2"'));
  assert.ok(read('src/lib/earnings.js').includes('beforeWhopFeesCents'));
  assert.ok(read('src/lib/earnings.js').includes('getWhopAccountBalance'));
});
test('Whop balance parser: after-fee available/pending from current + legacy shapes', () => {
  // Host Dec 22: $1+$2 tips = $2.40 before fees, $1.55 after fees pending.
  const current = whopBalanceCents({ balances: [{ currency: 'usd', balance: '1.55',
    breakdown: { available: '0', pending: '1.55', reserve: '0' } }] });
  assert.deepEqual(current, { availableCents: 0, pendingCents: 155, reserveCents: 0, afterFeesCents: 155, currency: 'USD' });
  const legacy = whopBalanceCents({ balances: [{ currency: 'usd', balance: 0.39, pending_balance: 1.16, reserve_balance: 0 }] });
  assert.equal(legacy.availableCents, 39);
  assert.equal(legacy.afterFeesCents, 155);
  assert.equal(whopBalanceCents({}), null);
  assert.equal(whopBalanceCents({ balances: [] }), null);
});

test('undeliverable payout email caught before Whop (Dec 24 QA #29/#30)', async () => {
  const { isUndeliverableEmail, isPayoutEmailBlock } = await import('../src/lib/whop.js');
  for (const e of ['qa@example.com','a@example.org','a@x.example','a@foo.test','a@localhost','']) assert.equal(isUndeliverableEmail(e), true, e);
  for (const e of ['real@gmail.com','caf@cuteyea.com','a@sub.example-real.com']) assert.equal(isUndeliverableEmail(e), false, e);
  assert.equal(isPayoutEmailBlock('Whop HTTP 400: The email you provided does not accept incoming mail'), true);
  assert.equal(isPayoutEmailBlock('Whop HTTP 500: boom'), false);
});
