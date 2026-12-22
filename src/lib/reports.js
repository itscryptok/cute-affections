// Shared report lists for /addy (admin, full detail) and /host
// (owner-ordered Dec 22 2026: no login, unlinked, noindex mirror of
// platform Reported issues + Flagged/reported users).
//
// /host privacy: sender name/email are never included, and message /
// preview text is scrubbed for email addresses, phone-like numbers,
// links and @handles before it leaves the API. Reporter/reported
// display label + handle + role are kept (that is the user-profile
// report itself); internal ids (participant/anon/chat/user) are not.

const guestLabel = (label) => String(label || '').replace(/^Stranger\b/, 'Guest');

export function redactReportText(text) {
  return String(text || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email hidden]')
    .replace(/https?:\/\/\S+|www\.\S+/gi, '[link hidden]')
    .replace(/(?:\+?\d[\s().-]*){7,}\d/g, '[number hidden]')
    .replace(/@[A-Za-z0-9_]{2,30}/g, '[handle hidden]')
    .slice(0, 2000);
}

// One unified flagged list — identical construction for /addy and
// /host so the two can never drift. `person` / `participantPerson`
// shape identities; callers pass their own (admin keeps ids, host
// passes the redacted shaper below).
export function buildFlaggedReports({
  reports = [], randomReports = [], flaggedDms = [], flaggedRandom = [],
  flaggedPosts = [], person, participantPerson,
}) {
  const flagged = [];
  for (const r of randomReports) {
    flagged.push({
      id: `randomReport:${r.id}`, type: 'random', source: 'report',
      reason: r.reason, status: r.status || 'OPEN', adminNote: r.adminNote,
      createdAt: r.createdAt, chatId: r.chatId,
      reporter: participantPerson(r.reporterParticipant),
      reported: participantPerson(r.reportedParticipant),
      reportKind: 'randomReport', reportId: r.id,
    });
  }
  for (const r of reports) {
    flagged.push({
      id: `report:${r.id}`, type: 'dm', source: 'report',
      reason: r.reason, status: r.status || 'OPEN', adminNote: r.adminNote,
      createdAt: r.createdAt, chatId: null,
      reporter: person(r.reporter), reported: person(r.reported),
      dmPair: [r.reporter.handle, r.reported.handle],
      reportKind: 'report', reportId: r.id,
    });
  }
  const seenChats = new Set(flagged.filter((f) => f.chatId).map((f) => f.chatId));
  for (const m of flaggedRandom) {
    if (seenChats.has(m.chatId)) continue;
    seenChats.add(m.chatId);
    flagged.push({
      id: `flaggedRandom:${m.chatId}`, type: 'random', source: 'flag',
      reason: m.flagReason || 'Flagged message', status: 'OPEN', adminNote: null,
      createdAt: m.createdAt, chatId: m.chatId,
      reporter: null, reported: participantPerson(m.sender),
      preview: m.body, messageId: m.id,
    });
  }
  const seenDmPairs = new Set();
  for (const m of flaggedDms) {
    const pair = [m.sender.handle, m.receiver.handle].sort().join('|');
    if (seenDmPairs.has(pair)) continue;
    seenDmPairs.add(pair);
    flagged.push({
      id: `flaggedDm:${pair}`, type: 'dm', source: 'flag',
      reason: m.flagReason || 'Flagged message', status: 'OPEN', adminNote: null,
      createdAt: m.createdAt, chatId: null,
      reporter: null, reported: person(m.sender),
      dmPair: [m.sender.handle, m.receiver.handle],
      preview: m.body, messageId: m.id,
    });
  }
  for (const p of flaggedPosts) {
    flagged.push({
      id: `post:${p.id}`, type: 'post', source: p.flagged ? 'flag' : 'moderated',
      reason: p.flagReason || `Post ${String(p.moderationStatus || '').toLowerCase()}`,
      status: p.moderationStatus === 'VISIBLE' ? 'OPEN' : p.moderationStatus,
      adminNote: null, createdAt: p.createdAt, chatId: null,
      reporter: null, reported: person(p.author),
      preview: p.body, postId: p.id, moderationStatus: p.moderationStatus,
    });
  }
  flagged.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return flagged;
}

// Redacted identity for /host: label/handle/role/kind only.
export function hostPerson(u, classify) {
  if (!u) return null;
  return {
    handle: u.handle || null,
    displayName: guestLabel(u.displayName),
    role: u.role || null,
    kind: classify ? classify(u) : (u.kind || null),
  };
}

// Public (/host) shape: platform issues + flagged/reported users,
// PII-redacted. Contact messages that are not "Report an issue" stay
// admin-only, exactly as the /addy tabs separate them.
export function hostReportsPayload({ contactMessages = [], flagged = [], gate = null }) {
  const issues = contactMessages
    .filter((m) => m.topic === 'Report an issue')
    .map((m) => ({
      id: `issue:${m.id}`,
      topic: m.topic,
      message: redactReportText(m.message),
      status: m.status || 'NEW',
      createdAt: m.createdAt,
      sender: 'hidden',
    }));
  const flaggedUsers = flagged.map((f) => ({
    id: f.id,
    type: f.type,
    source: f.source,
    reason: redactReportText(f.reason),
    status: f.status || 'OPEN',
    createdAt: f.createdAt,
    reporter: f.reporter ? hostPerson(f.reporter) : null,
    reported: f.reported ? hostPerson(f.reported) : null,
    preview: f.preview ? redactReportText(f.preview) : null,
  }));
  return {
    generatedAt: new Date().toISOString(),
    privacy: 'Sender name/email hidden; emails, numbers, links and @handles scrubbed from message text. Full detail stays in the admin panel.',
    gate,
    counts: {
      issues: issues.length,
      newIssues: issues.filter((i) => i.status === 'NEW').length,
      flaggedUsers: flaggedUsers.length,
      openFlaggedUsers: flaggedUsers.filter((f) => f.status === 'OPEN').length,
    },
    issues,
    flaggedUsers,
  };
}
