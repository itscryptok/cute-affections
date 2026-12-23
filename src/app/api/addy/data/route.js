import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { addySession } from '@/lib/addy';
import { listActivity } from '@/lib/activity';
import { listReviewsForAdmin } from '@/lib/reviews';
import { listContactMessagesForAdmin } from '@/lib/contact';
import { buildFlaggedReports, getEmailUsage } from '@/lib/reports';
import { reconcileAllPending } from '@/lib/whop-reconcile';
import { adminChatUnreadTotal } from '@/lib/admin-chat';

export const dynamic = 'force-dynamic';
const guestLabel = (label) => String(label || '').replace(/^Stranger\b/, 'Guest');

// Account classification for counts: real human vs placeholder/host/demo/QA.
import { classifyAccount, placeholderState } from '@/lib/placeholder';
export const classify = classifyAccount;

const person = (u) => u && ({
  handle: u.handle, displayName: u.displayName, role: u.role, status: u.status,
  kind: classify(u),
});

// /addy dashboard data: overview counts, flagged conversations (random
// chats, diary DMs, posts, reports), registered users with payment
// summaries, guest sessions, recent audit log. Admin session required.
export async function GET(req) {
  const session = await addySession(req).catch(() => null);
  if (!session) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  await reconcileAllPending().catch(() => {});
  const activityMinutes = Math.min(10080, Math.max(1,
    Number(new URL(req.url).searchParams.get('activityMinutes')) || 20));

  const [users, reports, randomReports, flaggedDms, flaggedRandom, flaggedPosts,
    anons, participants, ledger, subs, tips, auditLog] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }),
    db.report.findMany({ orderBy: { createdAt: 'desc' }, take: 200, include: { reporter: true, reported: true } }),
    db.randomReport.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
    db.message.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true, receiver: true } }),
    db.randomMessage.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true } }),
    db.post.findMany({
      where: { OR: [{ flagged: true }, { moderationStatus: { in: ['HIDDEN', 'REMOVED'] } }] },
      orderBy: { createdAt: 'desc' }, take: 100, include: { author: true },
    }),
    db.anonSession.findMany({ orderBy: { lastSeenAt: 'desc' }, take: 100 }),
    db.participant.findMany({ take: 1000 }),
    db.paymentLedger.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }).catch(() => []),
    db.subscription.findMany({ include: { client: true, caf: true }, orderBy: { createdAt: 'desc' }, take: 500 }),
    db.tip.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }).catch(() => []),
    db.adminAuditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
  ]);
  const activity = await listActivity(activityMinutes).catch(() => ({ sinceMinutes: activityMinutes, events: [], people: [] }));
  const reviews = await listReviewsForAdmin(200).catch(() => []);
  const contactMessages = await listContactMessagesForAdmin(200).catch(() => []);

  const userById = new Map(users.map((u) => [u.id, u]));
  const participantById = new Map(participants.map((p) => [p.id, p]));
  const participantPerson = (p) => {
    if (!p) return null;
    const u = p.userId ? userById.get(p.userId) : null;
    if (u) return person(u);
    return {
      handle: p.handle || null, displayName: guestLabel(p.displayName),
      role: p.role, status: null, kind: 'guest',
      participantId: p.id, anonId: p.anonId || null,
    };
  };

  /* ---- flagged conversations, one unified list (shared with /host) ---- */
  const flagged = buildFlaggedReports({
    reports,
    randomReports: randomReports.map((r) => ({
      ...r,
      reporterParticipant: participantById.get(r.reporterParticipantId),
      reportedParticipant: participantById.get(r.reportedParticipantId),
    })),
    flaggedDms, flaggedRandom, flaggedPosts, person, participantPerson,
  });

  /* ---- registered users + ledger summary ---- */
  const ledgerByUser = new Map();
  const bumpLedger = (userId, fn) => {
    if (!userId) return;
    if (!ledgerByUser.has(userId)) {
      ledgerByUser.set(userId, { tipsReceivedCents: 0, tipsSentCents: 0, subsReceivedCents: 0, subsPaidCents: 0, payments: 0 });
    }
    fn(ledgerByUser.get(userId));
  };
  for (const l of ledger.filter((x) => ['PAID', 'ACTIVE'].includes(x.status))) {
    bumpLedger(l.recipientUserId, (s) => {
      s.payments += 1;
      if (l.type === 'TIP') s.tipsReceivedCents += l.netCents; else s.subsReceivedCents += l.netCents;
    });
    bumpLedger(l.payerUserId, (s) => {
      if (l.type === 'TIP') s.tipsSentCents += l.amountCents; else s.subsPaidCents += l.amountCents;
    });
  }
  const activeSubs = subs.filter((s) => s.status === 'ACTIVE');
  const userRows = users.map((u) => ({
    id: u.id, handle: u.handle, displayName: u.displayName, email: u.email,
    role: u.role, status: u.status, kind: classify(u),
    placeholder: !!u.placeholder, placeholderHiddenAt: u.placeholderHiddenAt || null,
    emailVerified: !!u.emailVerifiedAt, availability: u.availability,
    availableForRandom: !!u.availableForRandom, lastSeenAt: u.lastSeenAt,
    priceCents: u.priceCents, kycStatus: u.kycStatus, createdAt: u.createdAt,
    avatarStatus: u.avatarStatus || 'NONE',
    activeSubsAsClient: activeSubs.filter((s) => s.clientId === u.id).length,
    activeSubsAsCaf: activeSubs.filter((s) => s.cafId === u.id).length,
    ledger: ledgerByUser.get(u.id) || { tipsReceivedCents: 0, tipsSentCents: 0, subsReceivedCents: 0, subsPaidCents: 0, payments: 0 },
  }));

  const kinds = { human: 0, demo: 0, qa: 0, host: 0, admin: 0, placeholder: 0 };
  const phState = await placeholderState(db).catch(() => null);
  const emailUsage = await getEmailUsage(db).catch(() => null);
  const adminChatUnread = await adminChatUnreadTotal().catch(() => 0);
  for (const u of userRows) kinds[u.kind] = (kinds[u.kind] || 0) + 1;
  const humanCafs = userRows.filter((u) => u.kind === 'human' && u.role === 'CAF' && u.status !== 'DELETED').length;

  const ledgerTipIds = new Set(ledger.filter((l) => l.type === 'TIP').map((l) => l.sourceId));
  const payments = [
    ...ledger.map((l) => ({
      id: l.id, kind: 'ledger', type: l.type, status: l.status, mock: l.mock !== false,
      amountCents: l.amountCents, platformCutCents: l.platformCutCents, netCents: l.netCents,
      payerLabel: guestLabel(l.payerLabel) || l.payerHandle || 'Guest',
      recipientHandle: l.recipientHandle, whopRef: l.whopRef, createdAt: l.createdAt,
      refundable: ['PAID', 'ACTIVE'].includes(l.status),
      refundNote: l.status === 'REFUNDED' ? 'Refunded to payer'
        : l.mock === false && !/^pay_/.test(String(l.whopRef || '')) ? 'Settled, no pay_ id stored — refund in Whop dashboard' : null,
    })),
    ...tips.filter((t) => !ledgerTipIds.has(t.id)).map((t) => ({
      id: t.id, kind: 'tip', type: 'TIP', status: t.status, mock: false,
      amountCents: t.amountCents, platformCutCents: t.platformCutCents, netCents: t.netCents,
      payerLabel: guestLabel(t.payerLabel), recipientHandle: t.recipientHandle,
      whopRef: t.whopTipId, createdAt: t.createdAt, refundable: false,
      refundNote: t.status === 'PENDING_PAYMENT'
        ? 'Pending Whop settlement — refund available once payment is confirmed' : `Tip ${t.status.toLowerCase()} — nothing to refund`,
    })),
  ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  return NextResponse.json({
    payments,
    overview: {
      openFlagged: flagged.filter((f) => f.status === 'OPEN').length,
      totalFlagged: flagged.length,
      users: userRows.filter((u) => u.status !== 'DELETED').length,
      cafs: userRows.filter((u) => u.role === 'CAF' && u.status !== 'DELETED').length,
      humanCafs,
      friends: userRows.filter((u) => u.role === 'CLIENT' && u.status !== 'DELETED').length,
      guestSessions: anons.length,
      activeGuestSessions: anons.filter((a) => a.status === 'ACTIVE'
        && Date.now() - new Date(a.lastSeenAt).getTime() < 10 * 60 * 1000).length,
      kinds,
      placeholders: phState ? {
        count: phState.placeholderCount, hidden: phState.hidden,
        hiddenAt: phState.hiddenAt, realSignups: phState.realCount, totalAccounts: phState.totalCount,
        threshold: phState.threshold,
        hostChatAllowed: phState.hostChatAllowed, hostChatLimit: phState.hostChatLimit,
      } : null,
      activeSubscriptions: activeSubs.length,
      pendingReviews: reviews.filter((r) => r.status === 'PENDING').length,
      contactMessages: contactMessages.length,
      newContactMessages: contactMessages.filter((m) => m.status === 'NEW').length,
      emailUsage,
      adminChatUnread,
    },
    reviews,
    contactMessages,
    flagged,
    users: userRows,
    guests: anons.map((a) => ({
      id: a.id, label: guestLabel(a.label), status: a.status,
      createdAt: a.createdAt, lastSeenAt: a.lastSeenAt,
    })),
    activity,
    auditLog: auditLog.map((a) => ({
      id: a.id, adminHandle: a.adminHandle, action: a.action,
      targetType: a.targetType, targetHandle: a.targetHandle,
      detail: a.detail, note: a.note, createdAt: a.createdAt,
    })),
  });
}
