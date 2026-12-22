// Random-chat matching scores (pure, unit-tested in tests/another-matching.test.mjs).
// Priority relation between two waiting participants:
// 0 = active subscription, 1 = pending tip credit, null = none.
// credit = the credit row that would be consumed on a tip-priority match.
export function priorityOf(a, b, subs, credits) {
  if (!a.userId || !b.userId || a.userId === b.userId) return null;
  const sub = subs.some(s => (s.clientId === a.userId && s.cafId === b.userId) ||
                             (s.clientId === b.userId && s.cafId === a.userId));
  if (sub) return { rank: 0, credit: null };
  const credit = credits.find(c => (c.payerUserId === a.userId && c.cafUserId === b.userId) ||
                                   (c.payerUserId === b.userId && c.cafUserId === a.userId));
  if (credit) return { rank: 1, credit };
  return null;
}
// "New chat" matching sequence (owner order Dec 20 2026): clicking New chat
// randomly matches another online CAF first, then a Friend, then a Guest,
// and the Host CAF (@cuteyea_host) again only if no one else is available.
// Subscription/tip priority (ranks 0/1) still sits above every tier, and
// block/report rules still override everything.
export const HOST_HANDLE = 'cuteyea_host';
export const isHostParticipant = (p) => p?.handle === HOST_HANDLE;
// Tier of a candidate partner for an "Another" seeker: lower = sooner.
export function anotherTier(p) {
  if (isHostParticipant(p)) return 5; // Host: last resort only
  if (p.kind === 'USER' && p.role === 'CAF') return 2; // another CAF
  if (p.kind === 'USER') return 3; // Friend
  return 4; // Guest
}
// A participant who just clicked Another carries an active avoid on the
// partner they left (120s, set by endChat reason 'next'). A 24h avoid is
// a block, not an Another seek — never treated as seeking, never bypassed.
export function isAnotherSeeker(p, now = Date.now()) {
  return !!(p?.avoidId && p.avoidUntil && new Date(p.avoidUntil).getTime() > now &&
    new Date(p.avoidUntil).getTime() - now <= 150000);
}
export function pairScore(a, b, subs, credits, now = Date.now(), options = {}) {
  // Host cutoff: at 500 total accounts the Host joins no new chat at
  // all — not even via subscription/tip priority.
  if (options.hostChatAllowed === false
      && (isHostParticipant(a) || isHostParticipant(b))) return null;
  // lower = higher priority; null = not allowed
  const pr = priorityOf(a, b, subs, credits);
  if (pr) return pr.rank; // 0 subscription, 1 tip credit — above all general
  const aSeeks = isAnotherSeeker(a, now), bSeeks = isAnotherSeeker(b, now);
  if (aSeeks || bSeeks) {
    // Directional: the clicker's sequence decides (CAF -> Friend -> Guest
    // -> Host). Both clicked: the worse directional tier governs so
    // neither clicker is jumped ahead of their own sequence.
    if (aSeeks && bSeeks) return Math.max(anotherTier(b), anotherTier(a));
    return aSeeks ? anotherTier(b) : anotherTier(a);
  }
  // General matching: Host is last resort here too, so a Guest starting
  // fresh also reaches a waiting CAF/Friend/Guest before the Host.
  if (isHostParticipant(a) || isHostParticipant(b)) return 5;
  if (a.kind === 'ANON' && b.kind === 'USER') return b.role === 'CAF' ? 2 : 3;
  if (b.kind === 'ANON' && a.kind === 'USER') return a.role === 'CAF' ? 2 : 3;
  if (a.kind === 'ANON' && b.kind === 'ANON') return 4;
  // Logged-in pairs: at least one CAF (dual role Dec 19 — a CAF is also a
  // Friend who may chat with, tip and subscribe to another CAF).
  if (a.kind === 'USER' && b.kind === 'USER' && (a.role === 'CAF' || b.role === 'CAF')) return 3;
  return null;
}

// Single active random-chat session per identity (owner rule Dec 20 2026):
// a New chat (start/next from a new client/tab/device) replaces any other
// active session for the same Guest/Friend/CAF identity. Participant rows
// are already unique per userId/anonId, so there is only ever one chat row;
// this claim map (single-instance API, like the in-memory rate limiter)
// records WHICH client owns that row. A replaced client polling/acting gets
// status 'replaced' and can never message/leave/block the new session.
// No client id (legacy/host scripts) = unclaimed, never replaced.
const chatClaims = globalThis.__caChatClaims || (globalThis.__caChatClaims = new Map());
const partnerLeftNotices = globalThis.__caPartnerLeft || (globalThis.__caPartnerLeft = new Map());
export function claimChatSession(participantId, clientId) {
  if (!clientId) return { owner: true, replacedClientId: null, claimed: false };
  const prev = chatClaims.get(participantId);
  if (prev && prev.clientId !== clientId) {
    chatClaims.set(participantId, { clientId, claimedAt: Date.now() });
    return { owner: true, replacedClientId: prev.clientId, claimed: true };
  }
  if (!prev) chatClaims.set(participantId, { clientId, claimedAt: Date.now() });
  return { owner: true, replacedClientId: null, claimed: !prev };
}
export function chatSessionOwner(participantId, clientId) {
  if (!clientId) return true;
  const cur = chatClaims.get(participantId);
  if (!cur) { chatClaims.set(participantId, { clientId, claimedAt: Date.now() }); return true; }
  return cur.clientId === clientId;
}
export function releaseChatSession(participantId, clientId) {
  const cur = chatClaims.get(participantId);
  if (cur && (!clientId || cur.clientId === clientId)) chatClaims.delete(participantId);
}
export function notePartnerLeft(participantId, chatId, reason) {
  partnerLeftNotices.set(participantId, { at: Date.now(), chatId, reason });
}
export function consumePartnerLeft(participantId) {
  return !!consumePartnerLeftNotice(participantId);
}
export function consumePartnerLeftNotice(participantId) {
  const n = partnerLeftNotices.get(participantId);
  if (!n) return null;
  partnerLeftNotices.delete(participantId);
  return Date.now() - n.at < 10 * 60 * 1000 ? n : null;
}
// Idle random chat (owner Dec 21): no message from either side for
// 2 minutes ends the session. Clock starts at match, resets on any message.
export const CHAT_IDLE_MS = 2 * 60 * 1000;
export function chatIdleDeadline(chatCreatedAt, lastMessageAt) {
  const start = Math.max(new Date(chatCreatedAt).getTime(),
    lastMessageAt ? new Date(lastMessageAt).getTime() : 0);
  return start + CHAT_IDLE_MS;
}
export function isChatIdle(chatCreatedAt, lastMessageAt, now = Date.now()) {
  return now >= chatIdleDeadline(chatCreatedAt, lastMessageAt);
}

