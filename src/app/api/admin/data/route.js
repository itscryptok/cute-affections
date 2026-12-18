import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
export const dynamic = 'force-dynamic';
// Mirrors src/app/admin/page.js data needs. Admin only; passwordHash is never
// included. User email/whopSubaccountId are included because the admin page
// displays them and this endpoint is admin-gated.
export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me || me.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only.' }, { status: 403 });
  const [users, dmMsgs, flaggedPosts, attempts, reports, subs, randomMsgs, tips, anons, randomReports] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: 'desc' } }),
    db.message.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true, receiver: true } }),
    db.post.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, include: { author: true } }),
    db.filterAttempt.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { user: true } }),
    db.report.findMany({ orderBy: { createdAt: 'desc' }, include: { reporter: true, reported: true } }),
    db.subscription.findMany({ include: { client: true, caf: true }, orderBy: { createdAt: 'desc' } }),
    db.randomMessage.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true } }),
    db.tip.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    db.anonSession.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    db.randomReport.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
  ]);
  const dm = dmMsgs.map(m => ({
    kind: 'dm', id: m.id, body: m.body, createdAt: m.createdAt,
    flagged: m.flagged, flagReason: m.flagReason,
    fromHandle: m.sender.handle, fromLabel: m.sender.displayName,
    toHandle: m.receiver.handle, toLabel: m.receiver.displayName,
  }));
  const random = randomMsgs.map(m => ({
    kind: 'random', id: m.id, body: m.body, createdAt: m.createdAt,
    flagged: m.flagged, flagReason: m.flagReason, chatId: m.chatId,
    fromHandle: m.sender.handle, fromLabel: m.sender.displayName,
    toHandle: null, toLabel: null,
  }));
  const messages = [...dm, ...random]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 200);
  const flaggedPostRows = flaggedPosts.map(p => ({
    id: p.id, body: p.body, createdAt: p.createdAt, flagReason: p.flagReason,
    authorHandle: p.author.handle, author: publicUser(p.author),
  }));
  const attemptRows = attempts.map(a => ({
    id: a.id, context: a.context, reason: a.reason, excerpt: a.excerpt, createdAt: a.createdAt,
    handle: a.user?.handle || null,
  }));
  const active = subs.filter(s => s.status === 'ACTIVE');
  return NextResponse.json({
    stats: {
      userCount: users.length,
      cafCount: users.filter(u => u.role === 'CAF').length,
      activeSubscriptionCount: active.length,
      grossCents: active.reduce((a, s) => a + s.priceCents, 0),
      platformCutCents: active.reduce((a, s) => a + s.platformCutCents, 0),
    },
    users: users.map(u => ({ ...publicUser(u), email: u.email, whopSubaccountId: u.whopSubaccountId, avatarStatus: u.avatarStatus || 'NONE' })),
    // Avatar moderation queue (Batch 3): new avatars show immediately and
    // wait here for approve/remove.
    avatarQueue: users.filter(u => u.avatarStatus === 'PENDING_REVIEW' && u.avatarData).map(u => ({
      handle: u.handle, displayName: u.displayName, role: u.role,
      avatarData: u.avatarData, avatarUpdatedAt: u.avatarUpdatedAt,
    })),
    messages,
    dmMessages: dm,
    randomMessages: random,
    flagged: { posts: flaggedPostRows, attempts: attemptRows },
    flaggedPosts: flaggedPostRows,
    attempts: attemptRows,
    subscriptions: subs.map(s => ({
      id: s.id, status: s.status, priceCents: s.priceCents,
      platformCutCents: s.platformCutCents, whopSubscriptionId: s.whopSubscriptionId,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd, currentPeriodEnd: s.currentPeriodEnd,
      createdAt: s.createdAt, client: publicUser(s.client), caf: publicUser(s.caf),
    })),
    tips: tips.map(t => ({
      id: t.id, payerLabel: t.payerLabel, recipientHandle: t.recipientHandle,
      recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
      platformCutCents: t.platformCutCents, netCents: t.netCents,
      status: t.status, createdAt: t.createdAt,
    })),
    reports: reports.map(r => ({
      id: r.id, reason: r.reason, createdAt: r.createdAt,
      reporterHandle: r.reporter.handle, reportedHandle: r.reported.handle,
    })),
    randomReports: randomReports.map(r => ({
      id: r.id, reason: r.reason, chatId: r.chatId, createdAt: r.createdAt,
      reporterParticipantId: r.reporterParticipantId, reportedParticipantId: r.reportedParticipantId,
    })),
    anons: anons.map(a => ({
      id: a.id, label: a.label, status: a.status,
      createdAt: a.createdAt, lastSeenAt: a.lastSeenAt,
    })),
    me: publicUser(me),
  });
}
