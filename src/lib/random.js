import crypto from 'crypto';
import { cookies, headers } from 'next/headers';
import { db } from './db';
import { currentUser } from './auth';
import { sessionSecret } from './session-token';
import { pairScore, priorityOf, isAnotherSeeker, isHostParticipant, isFriendParticipant, isGuestGuestPair, notePartnerLeft, CHAT_IDLE_MS, chatIdleDeadline, isChatIdle } from './matching';
import { ensureFavoriteTable, cameOnline, notifyFavoriteWatchers } from './favorites';
import { recordActivity } from './activity';
import { placeholderState, HOST_CHAT_TOTAL_ACCOUNT_LIMIT } from './placeholder';
export { pairScore, anotherTier, friendTier, cafTier, isCafParticipant, isFriendParticipant, isAnotherSeeker, isHostParticipant, HOST_HANDLE, claimChatSession, chatSessionOwner, releaseChatSession, consumePartnerLeft, consumePartnerLeftNotice, CHAT_IDLE_MS, chatIdleDeadline, isChatIdle } from './matching';

// Anon token/IP hashing uses the same env-only secret rule as sessions
// (Batch 5): no dev-secret fallback in production. If the secret is missing
// in production we hash with a fixed label instead — anon identity still
// works (tokens are 24 random bytes), it just loses the pepper, and
// session auth itself fails closed in that state anyway.
const hash = (v) => crypto.createHash('sha256').update((sessionSecret() || 'no-secret-configured') + v).digest('hex');
// Mobile app-switch grace (Dec 20 2026 bug): phones suspend timers/polling
// when the user switches apps, so lastSeenAt goes stale through no fault of
// the user. Previously FRESH_MS=25s ended the CHAT (partner-disconnected)
// after ~25s unseen. Now: a matched chat / queue place survives a temporary
// disconnect for GRACE_MS; the partner sees "reconnecting" meanwhile.
// Matching still only pairs people seen recently (MATCH_FRESH_MS) so nobody
// is matched to someone who has been gone for minutes.
export const GRACE_MS = 10 * 60 * 1000; // chat/queue survives 10 min unseen
export const MATCH_FRESH_MS = 90 * 1000; // matchable if seen in last 90s
export const RECONNECTING_MS = 20 * 1000; // partner unseen this long = reconnecting
export const FRESH_MS = MATCH_FRESH_MS;
// Dec 20 terminology: unregistered users are Guests. Normalize legacy
// Stranger labels already stored in the DB so they never display again.
export const guestLabel = (label) => String(label || '').replace(/^Stranger\b/, 'Guest');

// Anon identity for random chat. The static frontend (cross-origin, no cookie)
// sends its persisted token as `x-anon-token` and stores the `anonToken` we
// return; same-origin callers keep using the ca_anon cookie. Either way the
// resolved raw token is attached as `anonToken` on the returned session.
export async function getOrCreateAnon() {
  const c = await cookies();
  const h = await headers().catch(() => null);
  const headerToken = h?.get('x-anon-token')?.trim() || null;
  const cookieToken = c.get('ca_anon')?.value || null;
  for (const raw of [headerToken, cookieToken]) {
    if (!raw) continue;
    const a = await db.anonSession.findUnique({ where: { tokenHash: hash(raw) } });
    if (a) {
      if (cookieToken !== raw) {
        try { c.set('ca_anon', raw, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 30 }); } catch { /* read-only context */ }
      }
      const label = guestLabel(a.label);
      if (label !== a.label) await db.anonSession.update({ where: { id: a.id }, data: { label } }).catch(() => {});
      return { ...a, label, anonToken: raw };
    }
  }
  // Adopt a well-formed client-generated token (Dec 22 self-count bug):
  // the static client now mints and persists ca_anon BEFORE its first
  // API call, so concurrent first requests (presence heartbeat, chat
  // poll) share one identity instead of each creating a separate Guest
  // participant that then counts as "1 online" to its own owner.
  const supplied = [headerToken, cookieToken].find(t => t && /^[A-Za-z0-9_-]{32,128}$/.test(t));
  const token = supplied || crypto.randomBytes(24).toString('hex');
  const ip = (h?.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  const label = `Guest #${1000 + Math.floor(Math.random() * 9000)}`;
  let a;
  try {
    a = await db.anonSession.create({ data: { tokenHash: hash(token), label, ipHash: hash(ip) } });
  } catch {
    // Concurrent first requests with the same client token: the other
    // request created the session — reuse it, never a duplicate.
    a = await db.anonSession.findUnique({ where: { tokenHash: hash(token) } });
    if (!a) throw new Error('anon session create failed');
  }
  try { c.set('ca_anon', token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 30 }); } catch { /* read-only context */ }
  return { ...a, anonToken: token };
}

// Read-only anon lookup for presence self-exclusion: resolves the
// x-anon-token / ca_anon cookie to an existing session WITHOUT creating
// one or touching lastSeenAt (a presence read must not make you "online").
export async function existingAnon() {
  const c = await cookies().catch(() => null);
  const h = await headers().catch(() => null);
  for (const raw of [h?.get('x-anon-token')?.trim(), c?.get('ca_anon')?.value]) {
    if (!raw) continue;
    const a = await db.anonSession.findUnique({ where: { tokenHash: hash(raw) } }).catch(() => null);
    if (a) return a;
  }
  return null;
}

export async function ensureParticipant() {
  const user = await currentUser().catch(() => null);
  // Sample CAF placeholders never match: treat as anonymous if a stale
  // session somehow exists (login is disabled for them).
  if (user && !user.placeholder) {
    let p = await db.participant.findUnique({ where: { userId: user.id } });
    const prevSeenAt = p?.lastSeenAt || null;
    const data = { kind: 'USER', displayName: user.displayName, handle: user.handle, role: user.role, lastSeenAt: new Date() };
    p = p ? await db.participant.update({ where: { id: p.id }, data })
          : await db.participant.create({ data: { ...data, userId: user.id } });
    await db.user.update({ where: { id: user.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
    await recordActivity(p, p.state === 'OFFLINE' ? 'joined' : undefined, p.state === 'OFFLINE' ? 'browsing' : undefined);
    // Favorite-online notify (Dec 23): offline -> online transition
    // only; fire-and-forget so presence/chat never wait on it.
    if (cameOnline(prevSeenAt)) notifyFavoriteWatchers(user, prevSeenAt).catch(() => {});
    return { participant: p, user, anon: null, anonToken: null };
  }
  const anon = await getOrCreateAnon();
  let p = await db.participant.findUnique({ where: { anonId: anon.id } });
  const data = { kind: 'ANON', displayName: guestLabel(anon.label), handle: null, role: 'CLIENT', lastSeenAt: new Date() };
  p = p ? await db.participant.update({ where: { id: p.id }, data })
        : await db.participant.create({ data: { ...data, anonId: anon.id } });
  await db.anonSession.update({ where: { id: anon.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
  await recordActivity(p, p.state === 'OFFLINE' ? 'joined' : undefined, p.state === 'OFFLINE' ? 'browsing' : undefined);
  return { participant: p, user: null, anon, anonToken: anon.anonToken || null };
}

export async function expireStale() {
  // Only after the full grace period — temporary app switches / screen
  // locks / network drops never end a chat. Explicit leave/next/block
  // still end immediately via endChat callers.
  const cutoff = new Date(Date.now() - GRACE_MS);
  const stale = await db.participant.findMany({ where: { lastSeenAt: { lt: cutoff }, state: { in: ['WAITING', 'CHATTING'] } } });
  for (const p of stale) {
    if (p.currentChatId) await endChat(p.currentChatId, 'partner-disconnected', p.id).catch(() => {});
    await db.participant.update({ where: { id: p.id }, data: { state: 'OFFLINE', wantsChat: false, currentChatId: null, queueSince: null } }).catch(() => {});
    await recordActivity(p, 'left', 'left');
  }
}

export async function endChat(chatId, reason, leaverId = null) {
  const chat = await db.chatSession.findUnique({ where: { id: chatId }, include: { members: true } });
  if (!chat || chat.status !== 'ACTIVE') return;
  await db.chatSession.update({ where: { id: chatId }, data: { status: 'ENDED', endReason: reason, endedAt: new Date() } });
  for (const m of chat.members) {
    if (m.participantId !== leaverId) notePartnerLeft(m.participantId, chatId, reason);
  }
  const idle = reason === 'idle-timeout';
  // Leave race (Dec 24 QA): endChat used to requeue BOTH members, and
  // the route set the leaver OFFLINE only afterwards — a partner poll
  // in between could rematch the leaver. Leaver goes OFFLINE here for
  // left/replaced/disconnected; next/blocked leavers requeue by design
  // (their routes also set WAITING). Partner always requeues.
  const leaverOffline = ['left', 'replaced', 'partner-disconnected'].includes(reason);
  for (const m of chat.members) {
    const other = chat.members.find(x => x.participantId !== m.participantId);
    const isLeaver = leaverId && m.participantId === leaverId;
    await db.participant.update({ where: { id: m.participantId }, data: (idle || (isLeaver && leaverOffline)) ? {
      // Idle end: nobody is auto-requeued (that would instantly rematch
      // the same silent pair). Both get a notice + Find someone new option;
      // 120s avoid also stops an immediate silent rematch if both requeue.
      currentChatId: null, state: 'OFFLINE', wantsChat: false, available: false,
      queueSince: null, avoidId: other?.participantId,
      avoidUntil: new Date(Date.now() + 120000),
    } : {
      currentChatId: null,
      state: 'WAITING',
      wantsChat: true, queueSince: new Date(),
      avoidId: reason === 'next' && m.participantId === leaverId ? other?.participantId : undefined,
      avoidUntil: reason === 'next' && m.participantId === leaverId ? new Date(Date.now() + 120000) : undefined,
    } }).catch(() => {});
    const mp = await db.participant.findUnique({ where: { id: m.participantId } }).catch(() => null);
    if (idle && mp?.userId) await db.user.update({ where: { id: mp.userId }, data: { availableForRandom: false } }).catch(() => {});
    if (mp) await recordActivity(mp, (idle || (isLeaver && leaverOffline)) ? 'left' : 'waiting', (idle || (isLeaver && leaverOffline)) ? 'left' : 'waiting');
  }
}

export async function expireIdleChats(now = Date.now()) {
  const cutoff = new Date(now - CHAT_IDLE_MS);
  const chats = await db.chatSession.findMany({
    where: { status: 'ACTIVE', createdAt: { lte: cutoff } },
    include: { members: { include: { participant: { select: { handle: true } } } },
      messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } } },
  }).catch(() => []);
  let ended = 0;
  for (const chat of chats) {
    // Host chats exempt from 2-min idle: Host silent rule is 3 min +
    // 20s (owner Dec 22), which the idle timer would pre-empt. Host
    // worker leaving / 10-min disconnect grace still ends the chat.
    if (chat.members?.some(m => isHostParticipant(m.participant))) continue;
    if (isChatIdle(chat.createdAt, chat.messages[0]?.createdAt, now)) {
      await endChat(chat.id, 'idle-timeout', null).catch(() => {});
      ended++;
    }
  }
  return ended;
}
async function activeSubs() {
  const subs = await db.subscription.findMany({ where: { status: 'ACTIVE' } });
  const now = Date.now();
  return subs.filter(s => !s.currentPeriodEnd || s.currentPeriodEnd.getTime() > now);
}
async function pendingCredits() {
  // Most recent tip first (Dec 19 owner order).
  return db.priorityCredit.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'desc' } }).catch(() => []);
}
// Host chat cutoff (owner Dec 22 2026): no new Host chat once total
// accounts (real humans + placeholders) reach 500. Count cached 30s —
// tryMatchAll runs on polls. On gate failure (DB hiccup) allow Host:
// a transient error must not silently retire coverage.
const hostGateCache = globalThis.__caHostGate || (globalThis.__caHostGate = { at: 0, allowed: true, total: null });
export async function hostChatGate() {
  if (Date.now() - hostGateCache.at < 30000) return hostGateCache;
  const st = await placeholderState(db).catch(() => null);
  if (st) {
    hostGateCache.at = Date.now();
    hostGateCache.allowed = st.hostChatAllowed;
    hostGateCache.total = st.totalCount;
  }
  return hostGateCache;
}
export { HOST_CHAT_TOTAL_ACCOUNT_LIMIT };

export async function tryMatchAll() {
  await expireIdleChats();
  await expireStale();
  const subs = await activeSubs();
  const credits = await pendingCredits();
  const gate = await hostChatGate();
  if (!gate.allowed) {
    // Retire Host from the queue: availability off, never matched again.
    // A Host chat already active when the count crossed may finish
    // (3:30 cap); no new Host involvement starts.
    const hosts = await db.participant.findMany({
      where: { handle: 'cuteyea_host', state: 'WAITING' } }).catch(() => []);
    for (const h of hosts) {
      await db.participant.update({ where: { id: h.id },
        data: { state: 'OFFLINE', wantsChat: false, available: false, queueSince: null } }).catch(() => {});
      if (h.userId) await db.user.update({ where: { id: h.userId },
        data: { availableForRandom: false } }).catch(() => {});
    }
  }
  for (let iter = 0; iter < 20; iter++) {
    const waiting = await db.participant.findMany({
      where: { state: 'WAITING', wantsChat: true, lastSeenAt: { gt: new Date(Date.now() - FRESH_MS) } },
      orderBy: { queueSince: 'asc' } });
    if (waiting.length < 2) return;
    const waitingUserIds = waiting.map(w => w.userId).filter(Boolean);
    // Friend order (Dec 23): favorite CAF -> tipped CAF -> any CAF ->
    // favorite Friend -> any Friend -> Guest. CAF order (Dec 23):
    // subscriber -> tipper/favorite-r -> any Friend -> favorite CAF ->
    // any CAF -> Guest. Load relations both ways for waiting users
    // (a CAF needs who tipped/favorited THEM); failures degrade to
    // no preference.
    await ensureFavoriteTable().catch(() => {});
    const [favorites, tipped] = waitingUserIds.length ? await Promise.all([
      db.favorite.findMany({ where: { OR: [{ userId: { in: waitingUserIds } }, { cafId: { in: waitingUserIds } }] }, select: { userId: true, cafId: true } }).catch(() => []),
      db.tip.findMany({ where: { status: 'PAID', OR: [{ payerUserId: { in: waitingUserIds } }, { recipientUserId: { in: waitingUserIds } }] },
        select: { payerUserId: true, recipientUserId: true } }).catch(() => []),
    ]) : [[], []];
    const blocks = waitingUserIds.length > 1
      ? await db.block.findMany({ where: { blockerId: { in: waitingUserIds }, blockedId: { in: waitingUserIds } } })
      : [];
    const blockedPair = (a, b) => !!(a.userId && b.userId &&
      blocks.some(bl => (bl.blockerId === a.userId && bl.blockedId === b.userId) ||
                        (bl.blockerId === b.userId && bl.blockedId === a.userId)));
    // Priority targets per waiting user (subscription CAFs, then tip CAFs).
    // A user with a priority target is HELD for that CAF (offline/busy =
    // waiting with a Skip option) unless they bypassed, or every target is
    // blocked/avoided — block/report always overrides priority.
    const targetsOf = (w) => {
      if (!w.userId) return [];
      const t = [];
      for (const s of subs) if (s.clientId === w.userId) t.push(s.cafId);
      for (const c of credits) if (c.payerUserId === w.userId && !t.includes(c.cafUserId)) t.push(c.cafUserId);
      return t;
    };
    const byUserId = new Map(waiting.filter(w => w.userId).map(w => [w.userId, w]));
    const heldForPriority = (w) => {
      const targets = targetsOf(w);
      if (!targets.length) return false;
      // A waiting favorite CAF releases the hold (favorite CAF is
      // matched before a tipped CAF in the Dec 23 Friend order).
      if (isFriendParticipant(w) && favorites.some(f => f.userId === w.userId && (() => {
        const t = byUserId.get(f.cafId);
        return t && t.role === 'CAF' && !isHostParticipant(t) && !blockedPair(w, t) &&
          !(w.avoidId === t.id && w.avoidUntil && w.avoidUntil > new Date()) &&
          !(t.avoidId === w.id && t.avoidUntil && t.avoidUntil > new Date());
      })())) return false;
      if (w.priorityBypassUntil && w.priorityBypassUntil > new Date()) return false;
      // Held unless every target is present-but-blocked/avoided.
      return targets.some(tid => {
        const t = byUserId.get(tid);
        if (!t) return true; // offline/busy: hold, Skip releases
        if (blockedPair(w, t)) return false;
        if (w.avoidId === t.id && w.avoidUntil && w.avoidUntil > new Date()) return false;
        if (t.avoidId === w.id && t.avoidUntil && t.avoidUntil > new Date()) return false;
        return true;
      });
    };
    let best = null;
    const nowMs = Date.now();
    // Current partner is excluded after Another (avoid), EXCEPT the Host:
    // rematching the Host is allowed as the tier-5 last resort when no
    // CAF/Friend/Guest candidate exists. A blocked Host (24h avoid / Block
    // row) is never bypassed — isAnotherSeeker only covers the 120s
    // Another avoid, and blockedPair still applies below.
    const avoidBlocks = (x, y) => x.avoidId === y.id && x.avoidUntil && x.avoidUntil > new Date() &&
      !(isHostParticipant(y) && isAnotherSeeker(x, nowMs));
    for (let i = 0; i < waiting.length; i++) for (let j = i + 1; j < waiting.length; j++) {
      const a = waiting[i], b = waiting[j];
      if (blockedPair(a, b)) continue;
      if (avoidBlocks(a, b) || avoidBlocks(b, a)) continue;
      const score = pairScore(a, b, subs, credits, Date.now(), { hostChatAllowed: gate.allowed, favorites, tipped });
      if (score === null) continue;
      const pr = priorityOf(a, b, subs, credits);
      if (!pr && (heldForPriority(a) || heldForPriority(b))) continue;
      // Priority target blocked/avoided: released payer gets a small
      // general-matching boost so block override does not strand them.
      const released = (w) => targetsOf(w).length > 0 && !heldForPriority(w) &&
        !(w.priorityBypassUntil && w.priorityBypassUntil > new Date());
      const seekerPair = isAnotherSeeker(a, nowMs) || isAnotherSeeker(b, nowMs);
      // An Another clicker's sequence must actually claim its candidate:
      // without this, the left-behind partner (back in WAITING) can steal
      // the Friend/Guest candidate at an equal/better general score.
      // Seeker tiers map to 1.2-1.5: below subscription (0) / tip (1)
      // priority, above every general pair (>= 1.5 after released boost,
      // and tier order 2<3<4<5 is preserved inside the mapping).
      const effScore = (pr || score < 2) ? score
        : seekerPair ? 1 + score / 10
        : score - ((released(a) || released(b)) ? 0.5 : 0);
      if (!seekerPair && isGuestGuestPair(a, b) && waiting.some(w => w.kind === 'USER' && !isHostParticipant(w) && !heldForPriority(w))) continue;
      const cand = { a, b, score: effScore, credit: pr?.credit || null,
        creditAt: pr?.credit ? pr.credit.createdAt.getTime() : 0,
        // Random within the tier for an Another seeker (owner order);
        // general matching keeps longest-waiting fairness.
        rand: seekerPair ? Math.random() : 0, seekerPair,
        wait: (a.queueSince?.getTime() || 0) + (b.queueSince?.getTime() || 0) };
      if (!best || cand.score < best.score ||
          (cand.score === best.score && cand.creditAt > best.creditAt) ||
          (cand.score === best.score && cand.creditAt === best.creditAt &&
            ((cand.seekerPair || best.seekerPair) ? cand.rand < best.rand : cand.wait < best.wait))) best = cand;
    }
    if (!best) return;
    const chat = await db.chatSession.create({ data: { members: { create: [{ participantId: best.a.id }, { participantId: best.b.id }] } } });
    await db.participant.updateMany({ where: { id: { in: [best.a.id, best.b.id] } },
      data: { state: 'CHATTING', currentChatId: chat.id, queueSince: null } });
    await recordActivity({ ...best.a, state: 'CHATTING', currentChatId: chat.id }, 'in-chat', 'in-chat');
    await recordActivity({ ...best.b, state: 'CHATTING', currentChatId: chat.id }, 'in-chat', 'in-chat');
    // Consume the tip credit ONLY now that the priority match actually
    // happened (atomic: only a still-PENDING row can be consumed).
    if (best.credit) {
      await db.priorityCredit.updateMany({
        where: { id: best.credit.id, status: 'PENDING' },
        data: { status: 'CONSUMED', consumedAt: new Date(), consumedChatId: chat.id },
      }).catch(() => {});
      const ix = credits.findIndex(c => c.id === best.credit.id);
      if (ix >= 0) credits.splice(ix, 1);
    }
  }
}

export async function participantState(p) {
  await tryMatchAll();
  const me = await db.participant.findUnique({ where: { id: p.id } });
  if (!me.currentChatId) {
    let priority = null;
    if (me.userId && me.state === 'WAITING' && !(me.priorityBypassUntil && me.priorityBypassUntil > new Date())) {
      const [subs, credits] = await Promise.all([activeSubs(), pendingCredits()]);
      const sub = subs.find(s => s.clientId === me.userId);
      const credit = credits.find(c => c.payerUserId === me.userId);
      if (sub) priority = { type: 'SUBSCRIPTION' };
      else if (credit) priority = { type: 'TIP' };
    }
    return { me: { ...me, displayName: guestLabel(me.displayName) }, status: me.state === 'WAITING' ? 'waiting' : 'idle', chat: null, partner: null, messages: [], priority };
  }
  const chat = await db.chatSession.findUnique({ where: { id: me.currentChatId },
    include: { members: { include: { participant: true } }, messages: { orderBy: { createdAt: 'asc' }, take: 200 } } });
  if (!chat || chat.status !== 'ACTIVE') return { me: { ...me, displayName: guestLabel(me.displayName) }, status: 'waiting', chat: null, partner: null, messages: [] };
  const partner = chat.members.find(m => m.participantId !== me.id)?.participant || null;
  let partnerUser = null, subscribed = false, subscribedToMe = false;
  if (partner?.userId) {
    partnerUser = await db.user.findUnique({ where: { id: partner.userId } });
    if (me.userId) {
      const s = await db.subscription.findUnique({ where: { clientId_cafId: { clientId: me.userId, cafId: partner.userId } } });
      subscribed = !!(s && s.status === 'ACTIVE' && (!s.currentPeriodEnd || s.currentPeriodEnd > new Date()));
      const s2 = await db.subscription.findUnique({ where: { clientId_cafId: { clientId: partner.userId, cafId: me.userId } } });
      subscribedToMe = !!(s2 && s2.status === 'ACTIVE' && (!s2.currentPeriodEnd || s2.currentPeriodEnd > new Date()));
    }
  }
  const partnerSeenAgoMs = partner?.lastSeenAt ? Date.now() - new Date(partner.lastSeenAt).getTime() : null;
  return { me: { ...me, displayName: guestLabel(me.displayName) }, status: 'chatting', chat, partner: partner ? { ...partner, displayName: guestLabel(partner.displayName) } : partner, partnerUser, subscribed, subscribedToMe,
    partnerReconnecting: partnerSeenAgoMs != null && partnerSeenAgoMs > RECONNECTING_MS,
    partnerSeenAgoMs, graceMs: GRACE_MS,
    idleEndsAt: (isHostParticipant(partner) || isHostParticipant(me)) ? null
      : new Date(chatIdleDeadline(chat.createdAt, chat.messages[chat.messages.length - 1]?.createdAt)).toISOString(),
    idleTimeoutMs: CHAT_IDLE_MS,
    messages: chat.messages.map(m => ({ id: m.id, body: m.body, mine: m.senderId === me.id, at: m.createdAt, kind: m.kind || 'TEXT', offerPriceCents: m.offerPriceCents ?? null, offerStatus: m.offerStatus ?? null })) };
}
