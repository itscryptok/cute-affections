import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { listContactMessagesForAdmin } from '@/lib/contact';
import { buildFlaggedReports, hostPerson, hostReportsPayload, getEmailUsage } from '@/lib/reports';
import { classifyAccount, placeholderState } from '@/lib/placeholder';

export const dynamic = 'force-dynamic';

// /host reports mirror (owner Dec 22 2026): no login, unlinked,
// noindex. Same platform Reported issues + Flagged/reported users as
// /addy, PII-redacted (see src/lib/reports.js). Read-only.
export async function GET() {
  const [users, reports, randomReports, flaggedDms, flaggedRandom,
    flaggedPosts, participants] = await Promise.all([
    db.user.findMany({ take: 1000 }),
    db.report.findMany({ orderBy: { createdAt: 'desc' }, take: 200, include: { reporter: true, reported: true } }),
    db.randomReport.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
    db.message.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true, receiver: true } }),
    db.randomMessage.findMany({ where: { flagged: true }, orderBy: { createdAt: 'desc' }, take: 100, include: { sender: true } }),
    db.post.findMany({
      where: { OR: [{ flagged: true }, { moderationStatus: { in: ['HIDDEN', 'REMOVED'] } }] },
      orderBy: { createdAt: 'desc' }, take: 100, include: { author: true },
    }),
    db.participant.findMany({ take: 1000 }),
  ]);
  const contactMessages = await listContactMessagesForAdmin(200).catch(() => []);
  const phState = await placeholderState(db).catch(() => null);
  const emailUsage = await getEmailUsage(db).catch(() => null);

  const userById = new Map(users.map((u) => [u.id, u]));
  const participantById = new Map(participants.map((p) => [p.id, p]));
  const person = (u) => hostPerson(u, classifyAccount);
  const participantPerson = (p) => {
    if (!p) return null;
    const u = p.userId ? userById.get(p.userId) : null;
    if (u) return person(u);
    return hostPerson({
      handle: p.handle || null, displayName: p.displayName,
      role: p.role, kind: 'guest',
    });
  };

  const flagged = buildFlaggedReports({
    reports,
    randomReports: randomReports.map((r) => ({
      ...r,
      reporterParticipant: participantById.get(r.reporterParticipantId),
      reportedParticipant: participantById.get(r.reportedParticipantId),
    })),
    flaggedDms, flaggedRandom, flaggedPosts, person, participantPerson,
  });

  const payload = hostReportsPayload({
    contactMessages,
    flagged,
    emailUsage,
    gate: phState ? {
      totalAccounts: phState.totalCount,
      realSignups: phState.realCount,
      placeholderCount: phState.placeholderCount,
      placeholdersHidden: phState.hidden,
      placeholderThreshold: phState.threshold,
      hostChatAllowed: phState.hostChatAllowed,
      hostChatLimit: phState.hostChatLimit,
    } : null,
  });

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
