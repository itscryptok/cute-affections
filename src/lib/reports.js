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
export function hostReportsPayload({ contactMessages = [], flagged = [], gate = null, emailUsage = null }) {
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
    emailUsage,
    counts: {
      issues: issues.length,
      newIssues: issues.filter((i) => i.status === 'NEW').length,
      flaggedUsers: flaggedUsers.length,
      openFlaggedUsers: flaggedUsers.filter((f) => f.status === 'OPEN').length,
      emailToday: emailUsage ? emailUsage.today.total : null,
      emailVerificationToday: emailUsage ? emailUsage.today.verification : null,
      emailAlert: emailUsage ? emailUsage.alert : false,
    },
    issues,
    flaggedUsers,
  };
}

/* ---------- Resend email usage alert (owner Dec 23 2026) ----------
   Resend free tier: 100 emails/day, 3,000/month. Verification email is
   a soft gate, but once the daily cap is hit Resend rejects sends and
   new signups cannot verify (password-reset and contact mail break
   too). Alert at 80/day so the owner can upgrade before signup mail
   is blocked. Counts are send ATTEMPTS recorded by the app itself:
   AuthToken rows (one per verification / password-reset email issued,
   created before the send, so a Resend rejection still counts) plus
   ContactMessage rows (one notification email each when a provider is
   configured). No recipient addresses are exposed. Day/month windows
   are UTC calendar boundaries. */
export const EMAIL_DAILY_LIMIT = 100;
export const EMAIL_ALERT_AT = 80;
export const EMAIL_MONTHLY_LIMIT = 3000;

export function buildEmailUsage({
  verificationToday = 0, passwordResetToday = 0, contactToday = 0,
  verificationMonth = 0, passwordResetMonth = 0, contactMonth = 0,
  now = new Date(),
} = {}) {
  const n = (v) => Math.max(0, Number(v) || 0);
  const today = {
    verification: n(verificationToday),
    passwordReset: n(passwordResetToday),
    contact: n(contactToday),
  };
  today.total = today.verification + today.passwordReset + today.contact;
  const month = {
    verification: n(verificationMonth),
    passwordReset: n(passwordResetMonth),
    contact: n(contactMonth),
  };
  month.total = month.verification + month.passwordReset + month.contact;
  const alert = today.total >= EMAIL_ALERT_AT;
  const level = today.total >= EMAIL_DAILY_LIMIT ? 'critical'
    : alert ? 'warning' : 'ok';
  const message = level === 'critical'
    ? `Email limit reached: ${today.total} emails attempted today (Resend free limit ${EMAIL_DAILY_LIMIT}/day). Verification emails may be blocked — upgrade Resend now.`
    : level === 'warning'
      ? `Email usage alert: ${today.total} of ${EMAIL_DAILY_LIMIT} daily Resend emails used today (${today.verification} verification). Upgrade Resend before verification emails are blocked.`
      : `Email usage OK: ${today.total} of ${EMAIL_DAILY_LIMIT} daily Resend emails used today (${today.verification} verification). Alert at ${EMAIL_ALERT_AT}/day.`;
  return {
    provider: 'resend',
    dailyLimit: EMAIL_DAILY_LIMIT,
    alertAt: EMAIL_ALERT_AT,
    monthlyLimit: EMAIL_MONTHLY_LIMIT,
    today,
    month,
    remainingToday: Math.max(0, EMAIL_DAILY_LIMIT - today.total),
    alert,
    level,
    message,
    window: 'UTC calendar day/month',
    countedAt: new Date(now).toISOString(),
  };
}

export async function getEmailUsage(db, now = new Date()) {
  const dayStart = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const safeCount = async (fn, label) => {
    try { return await fn(); } catch (err) {
      console.error('[email-usage]', label, String(err && err.message ? err.message : err).slice(0, 200));
      return 0;
    }
  };
  const tokenCount = (purpose, since) => safeCount(
    () => db.authToken.count({ where: { purpose, createdAt: { gte: since } } }),
    `authToken ${purpose}`);
  const contactCount = (since) => safeCount(
    () => db.contactMessage.count({ where: { createdAt: { gte: since } } }),
    'contactMessage');
  const [verificationToday, passwordResetToday, contactToday,
    verificationMonth, passwordResetMonth, contactMonth] = await Promise.all([
    tokenCount('VERIFY_EMAIL', dayStart),
    tokenCount('RESET_PASSWORD', dayStart),
    contactCount(dayStart),
    tokenCount('VERIFY_EMAIL', monthStart),
    tokenCount('RESET_PASSWORD', monthStart),
    contactCount(monthStart),
  ]);
  return buildEmailUsage({
    verificationToday, passwordResetToday, contactToday,
    verificationMonth, passwordResetMonth, contactMonth, now,
  });
}
