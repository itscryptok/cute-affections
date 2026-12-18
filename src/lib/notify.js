// In-app notifications + unread tracking (Batch 4, Dec 18 2026).
//
// Notifications are rows the client polls (presence heartbeat carries the
// counts; #/notifications lists them). No push and no email yet — the email
// provider is a pending human loop (Batch 2 mailer), so nothing here sends
// mail. notify() never throws: a notification failure must not break the
// DM/subscribe/tip that triggered it.
//
// Unread: ThreadRead.lastReadAt per (reader, other). Unread for a thread =
// diary DMs from `other` after lastReadAt PLUS registered random-chat
// messages from `other` after lastReadAt (anonymous Strangers have no
// username/thread and never count). Opening the diary thread marks read.
import { db } from './db';

export { NOTIFICATION_TYPES } from './notification-types';
import { NOTIFICATION_TYPES } from './notification-types';

export async function notify(userId, { type, title, body = '', actorHandle = null, link = null }) {
  if (!userId || !NOTIFICATION_TYPES.includes(type)) return null;
  // Batch 6: deleted accounts receive nothing (tombstone rows stay clean).
  const recipient = await db.user.findUnique({ where: { id: userId }, select: { status: true } }).catch(() => null);
  if (!recipient || recipient.status === 'DELETED') return null;
  try {
    return await db.notification.create({
      data: {
        userId, type,
        title: String(title || '').slice(0, 160),
        body: String(body || '').slice(0, 300),
        actorHandle: actorHandle || null,
        link: link || null,
      },
    });
  } catch (e) {
    console.error('[notify] failed', type, e?.message || e);
    return null;
  }
}

export async function markThreadRead(userId, otherId) {
  if (!userId || !otherId || userId === otherId) return;
  try {
    await db.threadRead.upsert({
      where: { userId_otherId: { userId, otherId } },
      create: { userId, otherId, lastReadAt: new Date() },
      update: { lastReadAt: new Date() },
    });
  } catch (e) {
    console.error('[notify] markThreadRead failed', e?.message || e);
  }
}

// Map otherUserId -> unread count (only >0 entries), plus total.
export async function unreadByOther(userId) {
  const counts = new Map();
  if (!userId) return { counts, total: 0 };
  try {
    const reads = await db.threadRead.findMany({
      where: { userId }, select: { otherId: true, lastReadAt: true },
    });
    const lastRead = new Map(reads.map((r) => [r.otherId, r.lastReadAt.getTime()]));
    const bump = (otherId, at) => {
      if (!otherId || otherId === userId) return;
      const since = lastRead.get(otherId);
      if (since != null && new Date(at).getTime() <= since) return;
      counts.set(otherId, (counts.get(otherId) || 0) + 1);
    };

    // Diary DMs received.
    const dms = await db.message.findMany({
      where: { receiverId: userId },
      select: { senderId: true, createdAt: true },
      orderBy: { createdAt: 'desc' }, take: 5000,
    });
    for (const m of dms) bump(m.senderId, m.createdAt);

    // Random-chat messages from a registered partner.
    const me = await db.participant.findUnique({ where: { userId } }).catch(() => null);
    if (me) {
      const memberships = await db.chatMember.findMany({
        where: { participantId: me.id }, select: { chatId: true },
      }).catch(() => []);
      const chatIds = memberships.map((m) => m.chatId);
      if (chatIds.length) {
        const members = await db.chatMember.findMany({
          where: { chatId: { in: chatIds } },
          include: { participant: { select: { id: true, userId: true } } },
        }).catch(() => []);
        const partnerByChat = new Map(); // chatId -> {participantId, userId}
        for (const m of members) {
          if (m.participantId === me.id) continue;
          if (m.participant.userId && m.participant.userId !== userId) {
            partnerByChat.set(m.chatId, { participantId: m.participantId, userId: m.participant.userId });
          }
        }
        if (partnerByChat.size) {
          const msgs = await db.randomMessage.findMany({
            where: { chatId: { in: [...partnerByChat.keys()] }, senderId: { not: me.id } },
            select: { chatId: true, senderId: true, createdAt: true },
            orderBy: { createdAt: 'desc' }, take: 5000,
          }).catch(() => []);
          for (const m of msgs) {
            const partner = partnerByChat.get(m.chatId);
            if (partner && m.senderId === partner.participantId) bump(partner.userId, m.createdAt);
          }
        }
      }
    }
  } catch (e) {
    console.error('[notify] unreadByOther failed', e?.message || e);
  }
  let total = 0;
  for (const n of counts.values()) total += n;
  return { counts, total };
}

export async function unreadNotificationCount(userId) {
  if (!userId) return 0;
  try {
    return await db.notification.count({ where: { userId, readAt: null } });
  } catch {
    return 0;
  }
}

// Both badge totals in one call (presence heartbeat / notifications list).
export async function badgeCounts(userId) {
  const [{ total }, notifications] = await Promise.all([
    unreadByOther(userId),
    unreadNotificationCount(userId),
  ]);
  return { unreadMessages: total, unreadNotifications: notifications };
}
