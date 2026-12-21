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
