import test from 'node:test';
import assert from 'node:assert/strict';
import { countPresence, sortOnlineFirst } from '../src/lib/presence-counts.js';
const now = Date.parse('2026-12-20T17:35:00Z');
const fresh = new Date(now - 5000), stale = new Date(now - 120000);
const P = (o) => ({ kind: 'USER', userId: 'u', role: 'CLIENT', state: 'OFFLINE', wantsChat: false, lastSeenAt: fresh, ...o });

test('counts caf/friend/guest/host, total = humans only', () => {
  const r = countPresence([
    P({ user: { handle: 'a_caf', role: 'CAF', status: 'ACTIVE' }, state: 'WAITING', wantsChat: true }),
    P({ user: { handle: 'b_friend', role: 'CLIENT', status: 'ACTIVE' } }),
    P({ kind: 'ANON', userId: null, user: null, state: 'WAITING', wantsChat: true }),
    P({ user: { handle: 'cuteyea_host', role: 'CAF', status: 'ACTIVE' }, state: 'WAITING', wantsChat: true }),
  ], now);
  assert.deepEqual(r.online, { total: 3, caf: 1, friend: 1, guest: 1, host: 1 });
  assert.deepEqual(r.waiting, { total: 2, caf: 1, friend: 0, guest: 1, host: 1 });
  assert.equal(r.freshSeconds, 90);
});
test('stale, placeholder and non-active excluded', () => {
  const r = countPresence([
    P({ lastSeenAt: stale, user: { handle: 'old', role: 'CAF', status: 'ACTIVE' } }),
    P({ user: { handle: 'maya_warm', role: 'CAF', status: 'ACTIVE', placeholder: true } }),
    P({ user: { handle: 'banned', role: 'CAF', status: 'BANNED' } }),
  ], now);
  assert.deepEqual(r.online, { total: 0, caf: 0, friend: 0, guest: 0, host: 0 });
});
test('online CAFs rank first, stable within groups', () => {
  const list = [{ handle: 'a' }, { handle: 'b', online: true }, { handle: 'c' }, { handle: 'd', online: true }];
  assert.deepEqual(sortOnlineFirst(list).map(c => c.handle), ['b', 'd', 'a', 'c']);
  assert.deepEqual(sortOnlineFirst([]), []);
});
