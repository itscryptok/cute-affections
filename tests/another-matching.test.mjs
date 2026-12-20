// "Another" matching sequence (Dec 20 2026): another CAF -> Friend ->
// Guest -> Host CAF last resort; priority above tiers; block never bypassed.
// Run: node --test tests/another-matching.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { pairScore, anotherTier, isAnotherSeeker } = await import('../src/lib/matching.js');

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

test('CAF seeker: another CAF beats Friend beats Guest beats Host', () => {
  const s = seeker({ kind: 'USER', role: 'CAF', handle: 'qa_seeker', userId: 'u-seeker' });
  assert.ok(pairScore(s, caf, [], [], now) < pairScore(s, friend, [], [], now));
  assert.ok(pairScore(s, friend, [], [], now) < pairScore(s, guest, [], [], now));
  assert.ok(pairScore(s, guest, [], [], now) < pairScore(s, host, [], [], now));
});

test('Friend seeker can match Friend (tier 3) after CAF', () => {
  const s = seeker({ kind: 'USER', role: 'CLIENT', handle: 'qa_seeker', userId: 'u-seeker' });
  assert.equal(pairScore(s, caf, [], [], now), 2);
  assert.equal(pairScore(s, friend, [], [], now), 3);
});

test('general matching: Host last, Friend-Friend still not general', () => {
  const g = { ...guest, avoidId: null, avoidUntil: null };
  assert.equal(pairScore(g, caf, [], [], now), 2);
  assert.equal(pairScore(g, friend, [], [], now), 3);
  assert.equal(pairScore(g, { ...guest, id: 'g2' }, [], [], now), 4);
  assert.equal(pairScore(g, host, [], [], now), 5);
  assert.equal(pairScore(friend, { ...friend, id: 'f2', userId: 'u-f2' }, [], [], now), null);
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
