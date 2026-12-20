import crypto from 'crypto';
import { cookies, headers } from 'next/headers';
import { db } from './db';
import { currentUser } from './auth';
import { sessionSecret } from './session-token';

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
  const token = crypto.randomBytes(24).toString('hex');
  const ip = (h?.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  const label = `Guest #${1000 + Math.floor(Math.random() * 9000)}`;
  const a = await db.anonSession.create({ data: { tokenHash: hash(token), label, ipHash: hash(ip) } });
  try { c.set('ca_anon', token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 30 }); } catch { /* read-only context */ }
  return { ...a, anonToken: token };
}

export async function ensureParticipant() {
  const user = await currentUser().catch(() => null);
  if (user) {
    let p = await db.participant.findUnique({ where: { userId: user.id } });
    const data = { kind: 'USER', displayName: user.displayName, handle: user.handle, role: user.role, lastSeenAt: new Date() };
    p = p ? await db.participant.update({ where: { id: p.id }, data })
          : await db.participant.create({ data: { ...data, userId: user.id } });
    await db.user.update({ where: { id: user.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
    return { participant: p, user, anon: null, anonToken: null };
  }
  const anon = await getOrCreateAnon();
  let p = await db.participant.findUnique({ where: { anonId: anon.id } });
  const data = { kind: 'ANON', displayName: guestLabel(anon.label), handle: null, role: 'CLIENT', lastSeenAt: new Date() };
  p = p ? await db.participant.update({ where: { id: p.id }, data })
        : await db.participant.create({ data: { ...data, anonId: anon.id } });
  await db.anonSession.update({ where: { id: anon.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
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
  }
}

export async function endChat(chatId, reason, leaverId = null) {
  const chat = await db.chatSession.findUnique({ where: { id: chatId }, include: { members: true } });
  if (!chat || chat.status !== 'ACTIVE') return;
  await db.chatSession.update({ where: { id: chatId }, data: { status: 'ENDED', endReason: reason, endedAt: new Date() } });
  for (const m of chat.members) {
    const other = chat.members.find(x => x.participantId !== m.participantId);
    await db.participant.update({ where: { id: m.participantId }, data: {
      currentChatId: null,
      state: m.participantId === leaverId ? 'WAITING' : 'WAITING',
      wantsChat: true, queueSince: new Date(),
      avoidId: reason === 'next' && m.participantId === leaverId ? other?.participantId : undefined,
      avoidUntil: reason === 'next' && m.participantId === leaverId ? new Date(Date.now() + 120000) : undefined,
    } }).catch(() => {});
  }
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
// Priority relation between two waiting participants:
// 0 = active subscription, 1 = pending tip credit, null = none.
// credit = the credit row that would be consumed on a tip-priority match.
function priorityOf(a, b, subs, credits) {
  if (!a.userId || !b.userId || a.userId === b.userId) return null;
  const sub = subs.some(s => (s.clientId === a.userId && s.cafId === b.userId) ||
                             (s.clientId === b.userId && s.cafId === a.userId));
  if (sub) return { rank: 0, credit: null };
  const credit = credits.find(c => (c.payerUserId === a.userId && c.cafUserId === b.userId) ||
                                   (c.payerUserId === b.userId && c.cafUserId === a.userId));
  if (credit) return { rank: 1, credit };
  return null;
}
function pairScore(a, b, subs, credits) {
  // lower = higher priority; null = not allowed
  const pr = priorityOf(a, b, subs, credits);
  if (pr) return pr.rank; // 0 subscription, 1 tip credit — above all general
  if (a.kind === 'ANON' && b.kind === 'USER') return b.role === 'CAF' ? 2 : 3;
  if (b.kind === 'ANON' && a.kind === 'USER') return a.role === 'CAF' ? 2 : 3;
  if (a.kind === 'ANON' && b.kind === 'ANON') return 4;
  // Logged-in pairs: at least one CAF (dual role Dec 19 — a CAF is also a
  // Friend who may chat with, tip and subscribe to another CAF).
  if (a.kind === 'USER' && b.kind === 'USER' && (a.role === 'CAF' || b.role === 'CAF')) return 3;
  return null;
}

export async function tryMatchAll() {
  await expireStale();
  const subs = await activeSubs();
  const credits = await pendingCredits();
  for (let iter = 0; iter < 20; iter++) {
    const waiting = await db.participant.findMany({
      where: { state: 'WAITING', wantsChat: true, lastSeenAt: { gt: new Date(Date.now() - FRESH_MS) } },
      orderBy: { queueSince: 'asc' } });
    if (waiting.length < 2) return;
    const waitingUserIds = waiting.map(w => w.userId).filter(Boolean);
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
    for (let i = 0; i < waiting.length; i++) for (let j = i + 1; j < waiting.length; j++) {
      const a = waiting[i], b = waiting[j];
      if (blockedPair(a, b)) continue;
      if (a.avoidId === b.id && a.avoidUntil && a.avoidUntil > new Date()) continue;
      if (b.avoidId === a.id && b.avoidUntil && b.avoidUntil > new Date()) continue;
      const score = pairScore(a, b, subs, credits);
      if (score === null) continue;
      const pr = priorityOf(a, b, subs, credits);
      if (!pr && (heldForPriority(a) || heldForPriority(b))) continue;
      // Priority target blocked/avoided: released payer gets a small
      // general-matching boost so block override does not strand them.
      const released = (w) => targetsOf(w).length > 0 && !heldForPriority(w) &&
        !(w.priorityBypassUntil && w.priorityBypassUntil > new Date());
      const effScore = score - (!pr && (released(a) || released(b)) ? 0.5 : 0);
      if (score === 4 && waiting.some(w => w.kind === 'USER' && !heldForPriority(w))) continue;
      const cand = { a, b, score: effScore, credit: pr?.credit || null,
        creditAt: pr?.credit ? pr.credit.createdAt.getTime() : 0,
        wait: (a.queueSince?.getTime() || 0) + (b.queueSince?.getTime() || 0) };
      if (!best || cand.score < best.score ||
          (cand.score === best.score && cand.creditAt > best.creditAt) ||
          (cand.score === best.score && cand.creditAt === best.creditAt && cand.wait < best.wait)) best = cand;
    }
    if (!best) return;
    const chat = await db.chatSession.create({ data: { members: { create: [{ participantId: best.a.id }, { participantId: best.b.id }] } } });
    await db.participant.updateMany({ where: { id: { in: [best.a.id, best.b.id] } },
      data: { state: 'CHATTING', currentChatId: chat.id, queueSince: null } });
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
    messages: chat.messages.map(m => ({ id: m.id, body: m.body, mine: m.senderId === me.id, at: m.createdAt, kind: m.kind || 'TEXT', offerPriceCents: m.offerPriceCents ?? null, offerStatus: m.offerStatus ?? null })) };
}
