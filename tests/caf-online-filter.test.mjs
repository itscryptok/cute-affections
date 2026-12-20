import test from 'node:test';
import assert from 'node:assert/strict';
import { isOnlineNow, ONLINE_FRESH_MS } from '../src/lib/presence-online.js';
const now = Date.parse('2026-12-20T13:50:00Z');
test('online: heartbeat seconds ago', () => {
  assert.equal(isOnlineNow([new Date(now - 8000)], now), true);
});
test('online: user activity fallback when no participant row', () => {
  assert.equal(isOnlineNow([undefined, new Date(now - 30000).toISOString()], now), true);
});
test('offline: stale beyond freshness window', () => {
  assert.equal(isOnlineNow([new Date(now - ONLINE_FRESH_MS - 1000)], now), false);
});
test('offline: never seen / invalid', () => {
  assert.equal(isOnlineNow([null, undefined, 'nope'], now), false);
  assert.equal(isOnlineNow([], now), false);
});
