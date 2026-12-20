// Single active random-chat session per identity (owner rule Dec 20 2026):
// a New chat from another client/tab/device replaces the previous session;
// the replaced client is no longer owner and cannot act on the new chat.
// Run: node --test tests/single-session.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
const { claimChatSession, chatSessionOwner, releaseChatSession, notePartnerLeft, consumePartnerLeft } =
  await import('../src/lib/matching.js');

test('first claim owns, same client resumes', () => {
  const c1 = claimChatSession('p1', 'client-a');
  assert.equal(c1.replacedClientId, null);
  assert.equal(chatSessionOwner('p1', 'client-a'), true);
  const again = claimChatSession('p1', 'client-a');
  assert.equal(again.replacedClientId, null);
});

test('new client replaces old: old is no longer owner', () => {
  claimChatSession('p2', 'client-a');
  const c2 = claimChatSession('p2', 'client-b');
  assert.equal(c2.replacedClientId, 'client-a');
  assert.equal(chatSessionOwner('p2', 'client-a'), false);
  assert.equal(chatSessionOwner('p2', 'client-b'), true);
});

test('latest wins again when old client starts a new chat', () => {
  claimChatSession('p3', 'client-a');
  claimChatSession('p3', 'client-b');
  const back = claimChatSession('p3', 'client-a');
  assert.equal(back.replacedClientId, 'client-b');
  assert.equal(chatSessionOwner('p3', 'client-b'), false);
});

test('no client id (legacy/host) is never replaced and does not replace', () => {
  claimChatSession('p4', 'client-a');
  assert.equal(chatSessionOwner('p4', null), true);
  assert.equal(claimChatSession('p4', null).replacedClientId, null);
  assert.equal(chatSessionOwner('p4', 'client-a'), true);
});

test('leave releases only the owning claim', () => {
  claimChatSession('p5', 'client-a');
  releaseChatSession('p5', 'client-b'); // replaced client cannot release new
  assert.equal(chatSessionOwner('p5', 'client-a'), true);
  releaseChatSession('p5', 'client-a');
  // After release the next poller claims (post-restart first-poll-wins).
  assert.equal(chatSessionOwner('p5', 'client-c'), true);
  assert.equal(chatSessionOwner('p5', 'client-a'), false);
});

test('partner-left notice is delivered once', () => {
  notePartnerLeft('p6', 'chat1', 'replaced');
  assert.equal(consumePartnerLeft('p6'), true);
  assert.equal(consumePartnerLeft('p6'), false);
});
