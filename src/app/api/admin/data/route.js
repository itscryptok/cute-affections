import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { ledgerRow } from '@/lib/payments';
export const dynamic = 'force-dynamic';
const guestLabel = (label) => String(label || '').replace(/^Stranger\b/, 'Guest');
// Mirrors src/app/admin/page.js data needs. Admin only; passwordHash is never
// included. User email/whopSubaccountId are included because the admin page
// displays them and this endpoint is admin-gated.
export async function GET(req) {
  const me = await currentUser().catch(() => null);
  if (!me || me.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only.' }, { status: 403 });
  const statusParam = (new URL(req.url).searchParams.get('status') || 'ALL').toUpperCase();
  const reportWhere = ['OPEN', 'RESOLVED', 'DISMISSED'].includes(statusParam) ? { status: statusParam } : {};
  const [users, dmMsgs, flaggedPosts, attempts, reports, subs, randomMsgs, tips, anons, randomReports,
    moderatedPosts, flaggedDms, flaggedRandom, auditLog, participants, ledger] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: 'desc' } }),
    db.message.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true, receiver: true } }),
    db.post.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, include: { author: true } }),
    db.filterAttempt.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { user: true } }),
    db.report.findMany({ where: reportWhere, orderBy: { createdAt: 'desc' }, take: 200, include: { reporter: true, reported: true } }),
    db.subscription.findMany({ include: { client: true, caf: true }, orderBy: { createdAt: 'desc' } }),
    db.randomMessage.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true } }),
    db.tip.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    db.anonSession.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    db.randomReport.findMany({ where: reportWhere, orderBy: { createdAt: 'desc' }, take: 200 }),
    // Moderation queue (Batch 5): hidden/removed posts stay reviewable,
    // flagged DMs/random messages are queue items, audit log is the trail.
    db.post.findMany({ where: { moderationStatus: { in: ['HIDDEN', 'REMOVED'] } }, orderBy: { moderatedAt: 'desc' }, take: 100, include: { author: true } }),
    db.message.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true, receiver: true } }),
    db.randomMessage.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true } }),
    db.adminAuditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }),
    db.participant.findMany({ take: 500 }),
    db.paymentLedger.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }).catch(() => []),
  ]);
  const dm = dmMsgs.map(m => ({
    kind: 'dm', id: m.id, body: m.body, createdAt: m.createdAt,
    flagged: m.flagged, flagReason: m.flagReason,
    fromHandle: m.sender.handle, fromLabel: guestLabel(m.sender.displayName),
    toHandle: m.receiver.handle, toLabel: m.receiver.displayName,
  }));
  const random = randomMsgs.map(m => ({
    kind: 'random', id: m.id, body: m.body, createdAt: m.createdAt,
    flagged: m.flagged, flagReason: m.flagReason, chatId: m.chatId,
    fromHandle: m.sender.handle, fromLabel: guestLabel(m.sender.displayName),
    toHandle: null, toLabel: null,
  }));
  const messages = [...dm, ...random]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 200);
  const postRow = p => ({
    id: p.id, body: p.body, createdAt: p.createdAt, flagged: p.flagged, flagReason: p.flagReason,
    moderationStatus: p.moderationStatus || 'VISIBLE', moderatedAt: p.moderatedAt, moderatedBy: p.moderatedBy,
    authorHandle: p.author.handle, author: publicUser(p.author),
  });
  const flaggedPostRows = flaggedPosts.map(postRow);
  // Queue posts = flagged (any visibility) + hidden/removed (even if the
  // flag was cleared), de-duplicated.
  const queuePostMap = new Map();
  for (const p of [...flaggedPosts, ...moderatedPosts]) queuePostMap.set(p.id, postRow(p));
  const queuePosts = [...queuePostMap.values()]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const attemptRows = attempts.map(a => ({
    id: a.id, context: a.context, reason: a.reason, excerpt: a.excerpt, createdAt: a.createdAt,
    handle: a.user?.handle || null, participantId: a.participantId || null,
  }));

  // Repeat-offender counts (Batch 5): per registered user — reports about
  // them + contact-filter attempts + flagged posts/DMs; per anonymous
  // Guest participant — random reports + filter attempts + flagged messages.
  // Counts are computed over the rows loaded above (latest 100-200 each),
  // which is the practical moderation window at this scale.
  const offenderMap = new Map();
  const bump = (key, init, field) => {
    if (!offenderMap.has(key)) offenderMap.set(key, { ...init, reports: 0, filterAttempts: 0, flags: 0, total: 0 });
    const o = offenderMap.get(key);
    o[field] += 1; o.total += 1;
  };
  const userById = new Map(users.map(u => [u.id, u]));
  const participantById = new Map(participants.map(p => [p.id, p]));
  const userInit = (u) => ({ kind: 'user', userId: u.id, handle: u.handle, displayName: u.displayName, role: u.role, status: u.status });
  const participantInit = (p) => p.userId && userById.get(p.userId)
    ? userInit(userById.get(p.userId))
    : { kind: 'anon', participantId: p.id, anonId: p.anonId || null, handle: null, displayName: guestLabel(p.displayName), role: p.role, status: null };
  for (const r of reports) bump(`user:${r.reportedId}`, userInit(r.reported), 'reports');
  for (const a of attempts) {
    if (a.userId && userById.get(a.userId)) bump(`user:${a.userId}`, userInit(userById.get(a.userId)), 'filterAttempts');
    else if (a.participantId && participantById.get(a.participantId)) {
      const p = participantById.get(a.participantId);
      const init = participantInit(p);
      bump(init.kind === 'user' ? `user:${init.userId}` : `participant:${p.id}`, init, 'filterAttempts');
    }
  }
  for (const p of flaggedPosts) bump(`user:${p.authorId}`, userInit(p.author), 'flags');
  for (const m of flaggedDms) bump(`user:${m.senderId}`, userInit(m.sender), 'flags');
  for (const r of randomReports) {
    const p = participantById.get(r.reportedParticipantId);
    if (!p) continue;
    const init = participantInit(p);
    bump(init.kind === 'user' ? `user:${init.userId}` : `participant:${p.id}`, init, 'reports');
  }
  for (const m of flaggedRandom) {
    const init = participantInit(m.sender);
    bump(init.kind === 'user' ? `user:${init.userId}` : `participant:${m.senderId}`, init, 'flags');
  }
  const repeatOffenders = [...offenderMap.values()]
    .sort((a, b) => b.total - a.total).slice(0, 50);
  const offenderByHandle = new Map(repeatOffenders.filter(o => o.handle).map(o => [o.handle, o]));
  const active = subs.filter(s => s.status === 'ACTIVE');
  return NextResponse.json({
    stats: {
      userCount: users.length,
      cafCount: users.filter(u => u.role === 'CAF').length,
      activeSubscriptionCount: active.length,
      grossCents: active.reduce((a, s) => a + s.priceCents, 0),
      platformCutCents: active.reduce((a, s) => a + s.platformCutCents, 0),
    },
    users: users.map(u => ({ ...publicUser(u), priceCents: u.priceCents ?? null, email: u.email, whopSubaccountId: u.whopSubaccountId, avatarStatus: u.avatarStatus || 'NONE' })),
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
    paymentLedger: ledger.map(ledgerRow),
    tips: tips.map(t => ({
      id: t.id, payerLabel: guestLabel(t.payerLabel), recipientHandle: t.recipientHandle,
      recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
      platformCutCents: t.platformCutCents, netCents: t.netCents,
      status: t.status, createdAt: t.createdAt,
    })),
    reports: reports.map(r => ({
      id: r.id, reason: r.reason, createdAt: r.createdAt,
      status: r.status || 'OPEN', adminNote: r.adminNote, resolvedBy: r.resolvedBy, resolvedAt: r.resolvedAt,
      reporterHandle: r.reporter.handle, reportedHandle: r.reported.handle,
      reportedStatus: r.reported.status,
      offender: offenderByHandle.get(r.reported.handle) || null,
    })),
    randomReports: randomReports.map(r => {
      const reported = participantById.get(r.reportedParticipantId);
      const reporter = participantById.get(r.reporterParticipantId);
      return {
        id: r.id, reason: r.reason, chatId: r.chatId, createdAt: r.createdAt,
        status: r.status || 'OPEN', adminNote: r.adminNote, resolvedBy: r.resolvedBy, resolvedAt: r.resolvedAt,
        reporterParticipantId: r.reporterParticipantId, reportedParticipantId: r.reportedParticipantId,
        reporterLabel: reporter ? (reporter.handle ? '@' + reporter.handle : guestLabel(reporter.displayName)) : null,
        reportedLabel: reported ? (reported.handle ? '@' + reported.handle : guestLabel(reported.displayName)) : null,
        reportedHandle: reported?.handle || null,
        reportedAnonId: reported?.anonId || null,
      };
    }),
    // Moderation queue (Batch 5) + audit trail.
    moderationQueue: {
      statusFilter: statusParam,
      posts: queuePosts,
      flaggedDms: flaggedDms.map(m => ({
        kind: 'dm', id: m.id, body: m.body, createdAt: m.createdAt, flagReason: m.flagReason,
        fromHandle: m.sender.handle, toHandle: m.receiver.handle,
      })),
      flaggedRandom: flaggedRandom.map(m => ({
        kind: 'random', id: m.id, body: m.body, createdAt: m.createdAt, flagReason: m.flagReason,
        chatId: m.chatId, fromHandle: m.sender.handle, fromLabel: guestLabel(m.sender.displayName),
      })),
      openReports: reports.filter(r => (r.status || 'OPEN') === 'OPEN').length
        + randomReports.filter(r => (r.status || 'OPEN') === 'OPEN').length,
    },
    repeatOffenders,
    auditLog: auditLog.map(a => ({
      id: a.id, adminHandle: a.adminHandle, action: a.action,
      targetType: a.targetType, targetId: a.targetId, targetHandle: a.targetHandle,
      detail: a.detail, note: a.note, createdAt: a.createdAt,
    })),
    anons: anons.map(a => ({
      id: a.id, label: guestLabel(a.label), status: a.status,
      createdAt: a.createdAt, lastSeenAt: a.lastSeenAt,
    })),
    me: publicUser(me),
  });
}
