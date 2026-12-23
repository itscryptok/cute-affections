import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { unreadByOther } from '@/lib/notify';
import { processDueCheckins } from '@/lib/checkins';
import { prioritySummary } from '@/lib/payments';

export const dynamic = 'force-dynamic';

// Conversation history stacked by username — registered CAF/Friends only.
// Aggregates, per other registered user:
//   - diary DMs (Message rows where I am sender or receiver)
//   - random chats (ChatSession/RandomMessage) where BOTH participants are
//     registered users. Guests have no username and are excluded.
// Returns only the signed-in user's own conversations; anonymous -> 401.
// Batch 4: real unreadCount per conversation from ThreadRead.lastReadAt
// (diary DMs + registered random-chat messages after it; opening the diary
// thread marks read). Derived aggregates still come from existing records
// in the shared emus-db (cute_affections schema).
export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me) {
    return NextResponse.json(
      { error: 'Log in first. Conversation history is for registered CAF and Friends only — Guests have no username history.' },
      { status: 401 }
    );
  }

  await processDueCheckins(); // poll-driven delivery of due check-ins (no cron at $0)
  const byUser = new Map(); // otherUserId -> aggregate
  function entry(otherId) {
    if (!byUser.has(otherId)) {
      byUser.set(otherId, {
        otherId,
        sources: new Set(),
        messageCount: 0,
        lastBody: null,
        lastAt: null,
        lastMine: false,
        lastKind: null,
      });
    }
    return byUser.get(otherId);
  }
  function note(otherId, source, body, createdAt, mine, kind) {
    if (!otherId || otherId === me.id) return;
    const e = entry(otherId);
    e.sources.add(source);
    e.messageCount += 1;
    const at = new Date(createdAt).getTime();
    if (!e.lastAt || at >= new Date(e.lastAt).getTime()) {
      e.lastBody = String(body || '').slice(0, 160);
      e.lastAt = createdAt;
      e.lastMine = !!mine;
      e.lastKind = kind || 'TEXT';
    }
  }

  // 1) Diary DMs.
  const dms = await db.message.findMany({
    where: { OR: [{ senderId: me.id }, { receiverId: me.id }] },
    orderBy: { createdAt: 'asc' },
    take: 2000,
    select: { senderId: true, receiverId: true, body: true, createdAt: true, kind: true },
  }).catch(() => []);
  for (const m of dms) {
    const otherId = m.senderId === me.id ? m.receiverId : m.senderId;
    note(otherId, m.kind === 'ADMIN' ? 'admin' : 'dm', m.body, m.createdAt, m.senderId === me.id, m.kind || 'TEXT');
  }

  // 2) Random chats with a registered partner.
  const myParticipant = await db.participant.findUnique({ where: { userId: me.id } }).catch(() => null);
  if (myParticipant) {
    const memberships = await db.chatMember.findMany({
      where: { participantId: myParticipant.id },
      select: { chatId: true },
    }).catch(() => []);
    const chatIds = memberships.map((m) => m.chatId);
    if (chatIds.length) {
      const members = await db.chatMember.findMany({
        where: { chatId: { in: chatIds } },
        include: { participant: { select: { id: true, userId: true, handle: true, kind: true } } },
      }).catch(() => []);
      // chatId -> other registered userId (null when partner was anonymous)
      const partnerByChat = new Map();
      for (const m of members) {
        if (m.participantId === myParticipant.id) continue;
        if (m.participant.userId && m.participant.userId !== me.id) {
          partnerByChat.set(m.chatId, m.participant.userId);
        }
      }
      const registeredChatIds = [...partnerByChat.keys()];
      if (registeredChatIds.length) {
        const msgs = await db.randomMessage.findMany({
          where: { chatId: { in: registeredChatIds } },
          orderBy: { createdAt: 'asc' },
          take: 5000,
          select: { chatId: true, senderId: true, body: true, kind: true, createdAt: true },
        }).catch(() => []);
        for (const m of msgs) {
          note(partnerByChat.get(m.chatId), 'random', m.body, m.createdAt,
            m.senderId === myParticipant.id, m.kind);
        }
      }
    }
  }

  const otherIds = [...byUser.keys()];
  if (!otherIds.length) {
    return NextResponse.json({ conversations: [], totalUnread: 0, me: publicUser(me) });
  }

  const [others, subs] = await Promise.all([
    db.user.findMany({ where: { id: { in: otherIds } } }).catch(() => []),
    db.subscription.findMany({
      where: { OR: [{ clientId: me.id }, { cafId: me.id }] },
      select: { clientId: true, cafId: true, status: true, priceCents: true },
    }).catch(() => []),
  ]);
  const userById = new Map(others.map((u) => [u.id, u]));
  const subByOther = new Map();
  for (const s of subs) {
    const otherId = s.clientId === me.id ? s.cafId : s.clientId;
    const prev = subByOther.get(otherId);
    // Prefer an ACTIVE subscription row if duplicates ever exist.
    if (!prev || (s.status === 'ACTIVE' && prev.status !== 'ACTIVE')) subByOther.set(otherId, s);
  }

  const { counts: unreadCounts, total: totalUnread } = await unreadByOther(me.id);
  const priority = await prioritySummary(me.id);
  const priorityByCaf = new Map();
  for (const c of priority.tipCredits) if (!priorityByCaf.has(c.cafId)) priorityByCaf.set(c.cafId, 'TIP');
  for (const c of priority.subscriptions) priorityByCaf.set(c.cafId, 'SUBSCRIPTION');
  const conversations = [];
  for (const e of byUser.values()) {
    const other = userById.get(e.otherId);
    if (!other) continue; // partner account gone — no username to stack under
    const sub = subByOther.get(e.otherId) || null;
    const subscribed = !!sub && sub.status === 'ACTIVE';
    conversations.push({
      handle: other.handle,
      displayName: other.displayName,
      role: other.role,
      partner: publicUser(other),
      // Batch 6: deleted partner — thread history stays, anonymized.
      partnerDeleted: other.status === 'DELETED',
      readOnly: other.status === 'DELETED',
      // Admin support thread opens without a subscription.
      isAdminPartner: other.role === 'ADMIN',
      dmUnlocked: subscribed || other.role === 'ADMIN',
      sources: [...e.sources],
      messageCount: e.messageCount,
      lastBody: e.lastBody,
      lastAt: e.lastAt,
      lastMine: e.lastMine,
      lastKind: e.lastKind,
      subscribed,
      subscriptionStatus: sub ? sub.status : null,
      subscriptionPriceCents: sub ? sub.priceCents : null,
      unreadCount: unreadCounts.get(e.otherId) || 0,
      priority: priorityByCaf.get(e.otherId) || null,
    });
  }
  conversations.sort((a, b) => new Date(b.lastAt || 0) - new Date(a.lastAt || 0));

  return NextResponse.json({ conversations, totalUnread, me: publicUser(me) });
}
