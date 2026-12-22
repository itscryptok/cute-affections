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
test('requesting self excluded: two guests see one other, never themselves', () => {
  const g1 = P({ kind: 'ANON', userId: null, anonId: 'anon1', user: null, state: 'WAITING', wantsChat: true });
  const g2 = P({ kind: 'ANON', userId: null, anonId: 'anon2', user: null, state: 'WAITING', wantsChat: true });
  const forG1 = countPresence([g1, g2], now, { anonId: 'anon1' });
  assert.deepEqual(forG1.online, { total: 1, caf: 0, friend: 0, guest: 1, host: 0 });
  assert.equal(forG1.waiting.total, 1);
  const alone = countPresence([g1], now, { anonId: 'anon1' });
  assert.deepEqual(alone.online, { total: 0, caf: 0, friend: 0, guest: 0, host: 0 });
  assert.equal(alone.waiting.total, 0);
});
test('logged-in self excluded by userId', () => {
  const me = P({ userId: 'me1', user: { handle: 'me_caf', role: 'CAF', status: 'ACTIVE' }, state: 'WAITING', wantsChat: true });
  const other = P({ userId: 'u2', user: { handle: 'other', role: 'CLIENT', status: 'ACTIVE' } });
  const r = countPresence([me, other], now, { userId: 'me1' });
  assert.deepEqual(r.online, { total: 1, caf: 0, friend: 1, guest: 0, host: 0 });
  assert.equal(r.waiting.total, 0);
});

test('activeChats counts distinct live chats, self chat via partner', () => {
  const a = P({ userId: 'a', state: 'CHATTING', currentChatId: 'chat1', user: { handle: 'a', role: 'CLIENT', status: 'ACTIVE' } });
  const b = P({ userId: 'b', state: 'CHATTING', currentChatId: 'chat1', user: { handle: 'b_caf', role: 'CAF', status: 'ACTIVE' } });
  const c = P({ kind: 'ANON', userId: null, anonId: 'g1', state: 'CHATTING', currentChatId: 'chat2', user: null });
  const host = P({ userId: 'h', state: 'CHATTING', currentChatId: 'chat2', user: { handle: 'cuteyea_host', role: 'CAF', status: 'ACTIVE' } });
  const idle = P({ userId: 'i', currentChatId: null, user: { handle: 'idle', role: 'CLIENT', status: 'ACTIVE' } });
  assert.equal(countPresence([a, b, c, host, idle], now).activeChats, 2);
  assert.equal(countPresence([a, b], now, { userId: 'a' }).activeChats, 1);
  assert.equal(countPresence([idle], now).activeChats, 0);
  // inChat = people in a chat (self/host excluded), for
  // "xx online, xx in a chat"; nobody else online => 0/0 (line hidden).
  assert.equal(countPresence([a, b, c, host, idle], now).inChat, 3);
  assert.equal(countPresence([a, b], now, { userId: 'a' }).inChat, 1);
  assert.equal(countPresence([idle], now, { userId: 'i' }).inChat, 0);
  assert.equal(countPresence([idle], now, { userId: 'i' }).online.total, 0);
});

test('stale currentChatId on waiting/offline participant is not in a chat', () => {
  const stale = P({ kind: 'ANON', userId: null, anonId: 'g9', state: 'WAITING', wantsChat: true, currentChatId: 'ended1', user: null });
  const r = countPresence([stale], now, { anonId: 'someone-else' });
  assert.equal(r.online.total, 1);
  assert.equal(r.inChat, 0);
  assert.equal(r.activeChats, 0);
  // Alone with a stale chat id: 0/0, line hidden on every page.
  const alone = countPresence([stale], now, { anonId: 'g9' });
  assert.equal(alone.online.total, 0);
  assert.equal(alone.inChat, 0);
});

test('lone stale CHATTING participant is not in a chat (pair only)', () => {
  const lone = P({ kind: 'ANON', userId: null, anonId: 'lone', state: 'CHATTING', currentChatId: 'gone1', user: null });
  const r = countPresence([lone], now, { anonId: 'owner' });
  assert.equal(r.online.total, 1);
  assert.equal(r.inChat, 0);
  assert.equal(r.activeChats, 0);
  const waiting = P({ kind: 'ANON', userId: null, anonId: 'w1', state: 'WAITING', wantsChat: true, currentChatId: 'gone1', user: null });
  assert.equal(countPresence([lone, waiting], now).inChat, 0);
});
