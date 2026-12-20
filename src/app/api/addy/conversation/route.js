import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { addySession } from '@/lib/addy';

export const dynamic = 'force-dynamic';
const guestLabel = (label) => String(label || '').replace(/^Stranger\b/, 'Guest');

// Full conversation for one flagged item. Admin visibility is disclosed
// to users in consent/Rules/Terms. Query: ?type=random&chatId=...
//   ?type=dm&a=<handle>&b=<handle>   ?type=post&id=...
export async function GET(req) {
  const session = await addySession(req).catch(() => null);
  if (!session) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const type = q.get('type');

  if (type === 'random') {
    const chatId = q.get('chatId');
    if (!chatId) return NextResponse.json({ error: 'chatId required.' }, { status: 400 });
    const [chat, members, messages] = await Promise.all([
      db.chatSession.findUnique({ where: { id: chatId } }).catch(() => null),
      db.chatMember.findMany({ where: { chatId }, include: { participant: true } }),
      db.randomMessage.findMany({
        where: { chatId }, orderBy: { createdAt: 'asc' }, take: 500,
        include: { sender: true },
      }),
    ]);
    if (!chat && !messages.length) return NextResponse.json({ error: 'Chat not found.' }, { status: 404 });
    return NextResponse.json({
      type, chatId, status: chat?.status || null, endReason: chat?.endReason || null,
      createdAt: chat?.createdAt || null, endedAt: chat?.endedAt || null,
      participants: members.map((m) => ({
        participantId: m.participant.id, anonId: m.participant.anonId || null,
        handle: m.participant.handle || null,
        label: m.participant.handle ? '@' + m.participant.handle : guestLabel(m.participant.displayName),
        role: m.participant.role, kind: m.participant.userId ? 'registered' : 'guest',
        userId: m.participant.userId || null,
      })),
      messages: messages.map((m) => ({
        id: m.id, body: m.body, kind: m.kind, flagged: m.flagged,
        flagReason: m.flagReason, createdAt: m.createdAt,
        from: m.sender.handle ? '@' + m.sender.handle : guestLabel(m.sender.displayName),
        fromHandle: m.sender.handle || null,
      })),
    });
  }

  if (type === 'dm') {
    const a = String(q.get('a') || '').toLowerCase();
    const b = String(q.get('b') || '').toLowerCase();
    if (!a || !b) return NextResponse.json({ error: 'a and b handles required.' }, { status: 400 });
    const [ua, ub] = await Promise.all([
      db.user.findUnique({ where: { handle: a } }).catch(() => null),
      db.user.findUnique({ where: { handle: b } }).catch(() => null),
    ]);
    if (!ua || !ub) return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    const messages = await db.message.findMany({
      where: {
        OR: [
          { senderId: ua.id, receiverId: ub.id },
          { senderId: ub.id, receiverId: ua.id },
        ],
      },
      orderBy: { createdAt: 'asc' }, take: 500,
      include: { sender: true },
    });
    return NextResponse.json({
      type,
      participants: [ua, ub].map((u) => ({
        handle: u.handle, label: '@' + u.handle, displayName: u.displayName,
        role: u.role, status: u.status, kind: 'registered', userId: u.id,
      })),
      messages: messages.map((m) => ({
        id: m.id, body: m.body, kind: m.kind, flagged: m.flagged,
        flagReason: m.flagReason, createdAt: m.createdAt,
        from: '@' + m.sender.handle, fromHandle: m.sender.handle,
      })),
    });
  }

  if (type === 'post') {
    const id = q.get('id');
    const post = id
      ? await db.post.findUnique({ where: { id }, include: { author: true } }).catch(() => null)
      : null;
    if (!post) return NextResponse.json({ error: 'Post not found.' }, { status: 404 });
    return NextResponse.json({
      type, postId: post.id, moderationStatus: post.moderationStatus,
      participants: [{
        handle: post.author.handle, label: '@' + post.author.handle,
        displayName: post.author.displayName, role: post.author.role,
        status: post.author.status, kind: 'registered', userId: post.author.id,
      }],
      messages: [{
        id: post.id, body: post.body, kind: 'POST', flagged: post.flagged,
        flagReason: post.flagReason, createdAt: post.createdAt,
        from: '@' + post.author.handle, fromHandle: post.author.handle,
      }],
    });
  }

  return NextResponse.json({ error: 'type must be random, dm or post.' }, { status: 400 });
}
