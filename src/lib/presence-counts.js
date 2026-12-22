// Live online counts (owner Dec 20 2026): know people are online BEFORE
// tapping Start chatting. Counts only — no identities, ever, for anyone.
// A person counts as online when their participant heartbeat / chat
// activity was seen within ONLINE_FRESH_MS (90s, same window matching
// uses). Logged-in clients heartbeat every 8s; Guests appear once they
// enter chat. The labeled Host CAF is counted separately from humans.
import { ONLINE_FRESH_MS, isOnlineNow } from './presence-online.js';

export const HOST_HANDLE = 'cuteyea_host';

// Online CAFs always rank at the top of the directory by default;
// stable within each group (original order preserved).
export function sortOnlineFirst(list) {
  return (list || [])
    .map((c, i) => [c, i])
    .sort((a, b) => (Number(!!b[0].online) - Number(!!a[0].online)) || (a[1] - b[1]))
    .map(([c]) => c);
}

// participants: [{kind:'USER'|'ANON', userId, anonId, role, handle, state,
// wantsChat, lastSeenAt, user?:{handle,role,status,placeholder}|null}]
// self: {userId?, anonId?} — the requesting person is NEVER counted to
// themselves (owner Dec 20: "1 person online" was himself). Counts are
// other people online/waiting only.
export function countPresence(participants, now = Date.now(), self = null) {
  const online = { total: 0, caf: 0, friend: 0, guest: 0, host: 0 };
  const waiting = { total: 0, caf: 0, friend: 0, guest: 0, host: 0 };
  // Active chats (owner Dec 21 2026): distinct live chat sessions with at
  // least one fresh participant (Host chats included). Self-exclusion
  // still counts your chat via your partner.
  const activeChatIds = new Set();
  // People (not sessions) currently in a chat, self/host excluded like
  // online.total, for the "xx online, xx in a chat" line (Dec 22).
  let inChat = 0;
  // In-chat = matched active PAIR only (owner Dec 22: home showed
  // "1 online, 1 in a chat" for a lone stale CHATTING participant whose
  // partner/chat was gone). Group CHATTING members by chat across ALL
  // rows (self/host included, so your partner still counts); a chat
  // with fewer than 2 chatting members is not an active pair.
  const pairSize = new Map();
  for (const p of participants || []) {
    if (p.currentChatId && p.state === 'CHATTING') {
      pairSize.set(p.currentChatId, (pairSize.get(p.currentChatId) || 0) + 1);
    }
  }
  for (const p of participants || []) {
    if (self && ((self.userId && p.userId === self.userId) ||
                 (self.anonId && p.anonId === self.anonId))) continue;
    if (!isOnlineNow([p.lastSeenAt], now)) continue;
    const user = p.user || null;
    if (user && (user.placeholder || user.status !== 'ACTIVE')) continue;
    const handle = (user && user.handle) || p.handle || '';
    let bucket;
    if (handle === HOST_HANDLE) bucket = 'host';
    else if (p.kind === 'ANON' || !p.userId && !user) bucket = 'guest';
    else if (((user && user.role) || p.role) === 'CAF') bucket = 'caf';
    else bucket = 'friend';
    online[bucket] += 1;
    if (bucket !== 'host') online.total += 1;
    // In a chat means actually chatting: a stale currentChatId left on a
    // WAITING/OFFLINE participant (chat ended, partner left, idle end)
    // must not count — that made home show "1 in a chat" while the
    // waiting screen showed 0 for the same session (Dec 22).
    if (p.currentChatId && p.state === 'CHATTING' && pairSize.get(p.currentChatId) >= 2) {
      activeChatIds.add(p.currentChatId);
      if (bucket !== 'host') inChat += 1;
    }
    if (p.state === 'WAITING' && p.wantsChat) {
      waiting[bucket] += 1;
      if (bucket !== 'host') waiting.total += 1;
    }
  }
  return { online, waiting, activeChats: activeChatIds.size, inChat, freshSeconds: ONLINE_FRESH_MS / 1000 };
}
