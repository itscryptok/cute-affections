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
export const FRESH_MS = 25000;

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
      return { ...a, anonToken: raw };
    }
  }
  const token = crypto.randomBytes(24).toString('hex');
  const ip = (h?.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  const label = `Stranger #${1000 + Math.floor(Math.random() * 9000)}`;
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
  const data = { kind: 'ANON', displayName: anon.label, handle: null, role: 'CLIENT', lastSeenAt: new Date() };
  p = p ? await db.participant.update({ where: { id: p.id }, data })
        : await db.participant.create({ data: { ...data, anonId: anon.id } });
  await db.anonSession.update({ where: { id: anon.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
  return { participant: p, user: null, anon, anonToken: anon.anonToken || null };
}

export async function expireStale() {
  const cutoff = new Date(Date.now() - FRESH_MS);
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
function pairScore(a, b, subs) {
  // lower = higher priority; null = not allowed
  const sub = (x, y) => x.userId && y.userId && subs.some(s => s.clientId === x.userId && s.cafId === y.userId);
  if (sub(a, b) || sub(b, a)) return 0;                       // 1 subscriber <-> subscribed
  if (a.kind === 'ANON' && b.kind === 'USER') return b.role === 'CAF' ? 1 : 2; // 2 random -> logged-in (CAF first)
  if (b.kind === 'ANON' && a.kind === 'USER') return a.role === 'CAF' ? 1 : 2;
  if (a.kind === 'ANON' && b.kind === 'ANON') return 3;       // 3 random <-> random
  // logged CAF (registered friend) <-> logged friend (client) may chat free;
  // CAF can suggest a subscription tier inside the chat.
  if (a.kind === 'USER' && b.kind === 'USER' && ((a.role === 'CAF') !== (b.role === 'CAF'))) return 2;
  return null;
}

export async function tryMatchAll() {
  await expireStale();
  const subs = await activeSubs();
  for (let iter = 0; iter < 20; iter++) {
    const waiting = await db.participant.findMany({
      where: { state: 'WAITING', wantsChat: true, lastSeenAt: { gt: new Date(Date.now() - FRESH_MS) } },
      orderBy: { queueSince: 'asc' } });
    if (waiting.length < 2) return;
    // Block enforcement (Batch 1, Dec 18 2026): a registered pair with a
    // Block row in EITHER direction is never matched in random chat — this
    // covers in-chat blocks and DM/profile blocks alike, and outlives the
    // 24h avoid window. Anonymous participants have no userId, so they are
    // covered by the 24h avoid only.
    const waitingUserIds = waiting.map(w => w.userId).filter(Boolean);
    const blocks = waitingUserIds.length > 1
      ? await db.block.findMany({ where: { blockerId: { in: waitingUserIds }, blockedId: { in: waitingUserIds } } })
      : [];
    const blockedPair = (a, b) => !!(a.userId && b.userId &&
      blocks.some(bl => (bl.blockerId === a.userId && bl.blockedId === b.userId) ||
                        (bl.blockerId === b.userId && bl.blockedId === a.userId)));
    let best = null;
    for (let i = 0; i < waiting.length; i++) for (let j = i + 1; j < waiting.length; j++) {
      const a = waiting[i], b = waiting[j];
      if (blockedPair(a, b)) continue;
      if (a.avoidId === b.id && a.avoidUntil && a.avoidUntil > new Date()) continue;
      if (b.avoidId === a.id && b.avoidUntil && b.avoidUntil > new Date()) continue;
      const score = pairScore(a, b, subs);
      if (score === null) continue;
      // random-random only if no logged-in user is waiting available
      if (score === 3 && waiting.some(w => w.kind === 'USER')) continue;
      const cand = { a, b, score, wait: (a.queueSince?.getTime() || 0) + (b.queueSince?.getTime() || 0) };
      if (!best || cand.score < best.score || (cand.score === best.score && cand.wait < best.wait)) best = cand;
    }
    if (!best) return;
    const chat = await db.chatSession.create({ data: { members: { create: [{ participantId: best.a.id }, { participantId: best.b.id }] } } });
    await db.participant.updateMany({ where: { id: { in: [best.a.id, best.b.id] } },
      data: { state: 'CHATTING', currentChatId: chat.id, queueSince: null } });
  }
}

export async function participantState(p) {
  await tryMatchAll();
  const me = await db.participant.findUnique({ where: { id: p.id } });
  if (!me.currentChatId) return { me, status: me.state === 'WAITING' ? 'waiting' : 'idle', chat: null, partner: null, messages: [] };
  const chat = await db.chatSession.findUnique({ where: { id: me.currentChatId },
    include: { members: { include: { participant: true } }, messages: { orderBy: { createdAt: 'asc' }, take: 200 } } });
  if (!chat || chat.status !== 'ACTIVE') return { me, status: 'waiting', chat: null, partner: null, messages: [] };
  const partner = chat.members.find(m => m.participantId !== me.id)?.participant || null;
  let partnerUser = null, subscribed = false;
  if (partner?.userId) {
    partnerUser = await db.user.findUnique({ where: { id: partner.userId } });
    if (me.userId) {
      const s = await db.subscription.findUnique({ where: { clientId_cafId: { clientId: me.userId, cafId: partner.userId } } });
      subscribed = !!(s && s.status === 'ACTIVE' && (!s.currentPeriodEnd || s.currentPeriodEnd > new Date()));
    }
  }
  return { me, status: 'chatting', chat, partner, partnerUser, subscribed,
    messages: chat.messages.map(m => ({ id: m.id, body: m.body, mine: m.senderId === me.id, at: m.createdAt, kind: m.kind || 'TEXT', offerPriceCents: m.offerPriceCents ?? null, offerStatus: m.offerStatus ?? null })) };
}
