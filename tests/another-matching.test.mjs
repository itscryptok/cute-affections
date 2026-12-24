// "Another" matching sequence (Dec 20 2026): another CAF -> Friend ->
// Guest -> Host CAF last resort; priority above tiers; block never bypassed.
// Run: node --test tests/another-matching.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { pairScore, anotherTier, friendTier, cafTier, isAnotherSeeker, isGuestGuestPair } = await import('../src/lib/matching.js');

const now = Date.now();
const seeker = (over = {}) => ({
  id: 'seeker', kind: 'ANON', role: 'CLIENT', handle: null, userId: null,
  avoidId: 'current-partner', avoidUntil: new Date(now + 120000), ...over,
});
const caf = { id: 'caf', kind: 'USER', role: 'CAF', handle: 'qa_caf', userId: 'u-caf' };
const friend = { id: 'fri', kind: 'USER', role: 'CLIENT', handle: 'qa_fri', userId: 'u-fri' };
const guest = { id: 'gst', kind: 'ANON', role: 'CLIENT', handle: null, userId: null };
const host = { id: 'host', kind: 'USER', role: 'CAF', handle: 'cuteyea_host', userId: 'u-host' };

test('Another tiers: CAF 2 < Friend 3 < Guest 4 < Host 5', () => {
  assert.equal(anotherTier(caf), 2);
  assert.equal(anotherTier(friend), 3);
  assert.equal(anotherTier(guest), 4);
  assert.equal(anotherTier(host), 5);
  const s = seeker();
  assert.equal(pairScore(s, caf, [], [], now), 2);
  assert.equal(pairScore(s, friend, [], [], now), 3);
  assert.equal(pairScore(s, guest, [], [], now), 4);
  assert.equal(pairScore(s, host, [], [], now), 5);
});

test('CAF seeker (Dec 23 order): Friend beats another CAF beats Guest beats Host', () => {
  const s = seeker({ kind: 'USER', role: 'CAF', handle: 'qa_seeker', userId: 'u-seeker' });
  assert.ok(pairScore(s, friend, [], [], now) < pairScore(s, caf, [], [], now));
  assert.ok(pairScore(s, caf, [], [], now) < pairScore(s, guest, [], [], now));
  assert.ok(pairScore(s, guest, [], [], now) < pairScore(s, host, [], [], now));
});

test('Friend seeker: any CAF (2.4) before any Friend (3.2)', () => {
  const s = seeker({ kind: 'USER', role: 'CLIENT', handle: 'qa_seeker', userId: 'u-seeker' });
  assert.equal(pairScore(s, caf, [], [], now), 2.4);
  assert.equal(pairScore(s, friend, [], [], now), 3.2);
});

test('general matching: Host last, Friend-Friend allowed as any Friend', () => {
  const g = { ...guest, avoidId: null, avoidUntil: null };
  assert.equal(pairScore(g, caf, [], [], now), 3.4); // CAF ranks Guest after any CAF (Dec 23), still ahead of Guest-Friend
  assert.equal(pairScore(g, friend, [], [], now), 4); // Friend ranks Guest last (Dec 23); guest-guest guard still prefers this pair
  assert.equal(pairScore(g, { ...guest, id: 'g2' }, [], [], now), 4);
  assert.equal(pairScore(g, host, [], [], now), 5);
  assert.equal(pairScore(friend, { ...friend, id: 'f2', userId: 'u-f2' }, [], [], now), 3.2);
});

test('subscription/tip priority ranks above Another tiers', () => {
  const s = seeker({ kind: 'USER', role: 'CLIENT', handle: 'qa_seeker', userId: 'u-seeker' });
  const subs = [{ clientId: 'u-seeker', cafId: 'u-host' }];
  assert.equal(pairScore(s, host, subs, [], now), 0);
  const credits = [{ payerUserId: 'u-seeker', cafUserId: 'u-fri', createdAt: new Date(now) }];
  assert.equal(pairScore(s, friend, [], credits, now), 1);
});

test('block avoid (24h) is not an Another seek', () => {
  const blocked = seeker({ avoidUntil: new Date(now + 86400000) });
  assert.equal(isAnotherSeeker(blocked, now), false);
  assert.equal(isAnotherSeeker(seeker(), now), true);
  assert.equal(isAnotherSeeker({ avoidId: null, avoidUntil: null }, now), false);
});

test('Friend joining order: fav CAF > tipped CAF > any CAF > fav Friend > any Friend > Guest > Host', () => {
  const me = { id: 'me', kind: 'USER', role: 'CLIENT', handle: 'qa_me', userId: 'u-me' };
  const favCaf = { ...caf, id: 'fc', userId: 'u-favcaf', handle: 'qa_favcaf' };
  const tipCaf = { ...caf, id: 'tc', userId: 'u-tipcaf', handle: 'qa_tipcaf' };
  const favFri = { ...friend, id: 'ff', userId: 'u-favfri', handle: 'qa_favfri' };
  const opts = { favorites: [{ userId: 'u-me', cafId: 'u-favcaf' }, { userId: 'u-me', cafId: 'u-favfri' }],
    tipped: [{ payerUserId: 'u-me', recipientUserId: 'u-tipcaf' }] };
  const scores = [favCaf, tipCaf, caf, favFri, friend, guest, host]
    .map(c => pairScore(me, c, [], [], now, opts));
  assert.deepEqual(scores, [0.5, 2.1, 2.4, 3, 3.2, 4, 5]); // tipped CAF pair = CAF tipper tier 2.1
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i - 1] < scores[i]);
  // Directional tiers agree; favorite CAF also beats a pending tip credit.
  assert.equal(friendTier(me, favCaf, opts.favorites, opts.tipped), 2);
  const credits = [{ payerUserId: 'u-me', cafUserId: 'u-tipcaf', createdAt: new Date(now) }];
  assert.ok(pairScore(me, favCaf, [], credits, now, opts) < pairScore(me, tipCaf, [], credits, now, opts));
  // Friend New-chat seeker follows the same order.
  const seek = { ...me, avoidId: 'x', avoidUntil: new Date(now + 120000) };
  assert.ok(pairScore(seek, favFri, [], [], now, opts) < pairScore(seek, friend, [], [], now, opts));
  assert.ok(pairScore(seek, friend, [], [], now, opts) < pairScore(seek, guest, [], [], now, opts));
});

test('CAF joining order: subscriber > tipper/favorite-r > any Friend > favorite CAF > any CAF > Guest > Host', () => {
  const me = { id: 'me', kind: 'USER', role: 'CAF', handle: 'qa_me', userId: 'u-me' };
  const subscriber = { ...friend, id: 'sub', userId: 'u-sub', handle: 'qa_sub' };
  const tipper = { ...friend, id: 'tip', userId: 'u-tipper', handle: 'qa_tipper' };
  const favoriter = { ...friend, id: 'fvr', userId: 'u-favoriter', handle: 'qa_favoriter' };
  const favCaf = { ...caf, id: 'fc', userId: 'u-favcaf', handle: 'qa_favcaf' };
  const opts = { favorites: [{ userId: 'u-favoriter', cafId: 'u-me' }, { userId: 'u-me', cafId: 'u-favcaf' }],
    tipped: [{ payerUserId: 'u-tipper', recipientUserId: 'u-me' }] };
  const subs = [{ clientId: 'u-sub', cafId: 'u-me' }];
  const scores = [subscriber, tipper, favoriter, friend, favCaf, caf, guest, host]
    .map(c => pairScore(me, c, subs, [], now, opts));
  assert.deepEqual(scores, [0, 2.1, 0.5, 2.4, 2.8, 3, 3.4, 5]);
  // Directional CAF tiers strictly follow the owner order.
  const tiers = [tipper, favoriter, friend, favCaf, caf, guest, host]
    .map(c => cafTier(me, c, opts.favorites, opts.tipped));
  assert.deepEqual(tiers, [2.1, 2.1, 2.6, 2.8, 3, 3.4, 5]);
  for (let i = 2; i < tiers.length; i++) assert.ok(tiers[i - 1] < tiers[i]);
  // CAF New-chat seeker follows the same order.
  const seek = { ...me, avoidId: 'x', avoidUntil: new Date(now + 120000) };
  assert.ok(pairScore(seek, friend, [], [], now, opts) < pairScore(seek, caf, [], [], now, opts));
  assert.ok(pairScore(seek, caf, [], [], now, opts) < pairScore(seek, guest, [], [], now, opts));
});

test('guest-guest guard only: Guest+Friend (score 4) is NOT guarded (Dec 24 QA #13)', () => {
  const g = { ...guest, avoidId: null, avoidUntil: null };
  assert.equal(pairScore(g, friend, [], [], now), 4);
  assert.equal(isGuestGuestPair(g, friend), false);
  assert.equal(isGuestGuestPair(friend, g), false);
  assert.equal(isGuestGuestPair(g, { ...guest, id: 'g2' }), true);
  assert.equal(isGuestGuestPair(g, caf), false);
});
