// Placeholder "Sample CAF" profiles (Dec 20 2026, owner order).
// Up to 10 honestly-labeled sample CAF profiles so the directory is not
// empty while real CAFs join. They are NOT real people: excluded from
// matching/online/subscribe/tip, login disabled, and protected by the
// placeholder flag so demo/QA cleanup never deletes them.
// Auto-hide (owner Dec 22 2026): once TOTAL accounts reach 50, placeholders
// hide from directory/feed/search and stay hidden (placeholderHiddenAt is
// set once, never cleared). Total = real human signups + placeholder Sample
// accounts; QA/demo/host/admin test accounts never inflate the count, so
// keeping QA during testing cannot trigger the hide early.
export const PLACEHOLDER_LIMIT = 10;
export const TOTAL_ACCOUNT_HIDE_THRESHOLD = 50;
// Host AI chat cutoff (owner Dec 22 2026, corrected same day): the Host
// stops joining chats once TOTAL accounts reach 500, using the same
// total definition as placeholder hide (real humans + placeholders;
// QA/demo/host/admin excluded). Placeholder hide remains 50 — do not
// conflate the two thresholds.
export const HOST_CHAT_TOTAL_ACCOUNT_LIMIT = 500;
export const hostChatAllowed = (totalCount) =>
  Number(totalCount || 0) < HOST_CHAT_TOTAL_ACCOUNT_LIMIT;

// Account classification: placeholder vs host/demo/QA/admin vs real human.
// QA patterns cover every test-account naming scheme used so far
// (qa*, d19_*/d20_* date-prefixed, convtest*, emoji QA, +cuteyea- emails).
export function classifyAccount(u) {
  if (!u) return 'human';
  if (u.placeholder) return 'placeholder';
  const h = String(u.handle || '').toLowerCase();
  const email = String(u.email || '').toLowerCase();
  if (h === 'cuteyea_host') return 'host';
  if (u.role === 'ADMIN' || h === 'admin') return 'admin';
  if (email.endsWith('@demo.local') || email.endsWith('@cuteaffections.local')) return 'demo';
  if (/^(qa|d\d+_|convtest|test|emoji|seed)/.test(h) || h.includes('_qa')
    || email.includes('+cuteyea-') || email.includes('@qa.')) return 'qa';
  return 'human';
}

export const isRealSignup = (u) =>
  !!u && u.status !== 'DELETED' && classifyAccount(u) === 'human';

export const countRealSignups = (users) => (users || []).filter(isRealSignup).length;

// Total accounts for the hide threshold: real humans + placeholders
// (non-deleted). QA/demo/host/admin excluded.
export const countTotalAccounts = (users) => (users || []).filter(
  (u) => !!u && u.status !== 'DELETED'
    && (classifyAccount(u) === 'human' || classifyAccount(u) === 'placeholder')).length;

// Pure threshold decision (unit-tested): hide once total accounts reach
// 50; already-hidden stays hidden even if the count later drops.
export function placeholdersShouldHide(totalCount, alreadyHidden) {
  return !!alreadyHidden || totalCount >= TOTAL_ACCOUNT_HIDE_THRESHOLD;
}

export const isPlaceholderVisible = (u) => !!u && !!u.placeholder && !u.placeholderHiddenAt;

// Server-side state check: counts total accounts (real humans +
// placeholders; QA/demo/host/admin excluded), and if total >= 50 stamps
// placeholderHiddenAt on every placeholder (once, permanent). Returns
// { realCount, totalCount, placeholderCount, hidden, hiddenAt, threshold }.
// Safe to call on
// directory/feed/profile/signup/addy reads; never throws to the caller
// path that wraps it in .catch, and a missing column (pre-migration)
// resolves to "not hidden" via the caller's catch.
export async function placeholderState(db) {
  const users = await db.user.findMany({
    select: { id: true, handle: true, email: true, bio: true, role: true, status: true, placeholder: true, placeholderHiddenAt: true },
  });
  const realCount = countRealSignups(users);
  const totalCount = countTotalAccounts(users);
  const placeholders = users.filter((u) => u.placeholder);

  // Copy-consistency sync (Dec 23 2026): Sample CAF bios/posts seeded with
  // the old married/faithful positioning are rewritten to the current
  // platonic homepage positioning, once, in place.
  const BIO_FIXES = {
    maya_warm: 'Warm chat buddy with genuinely kind words. I remember the small details and cheer your small wins.',
    june_sunny: 'Sunny check-ins and jokes, honest encouragement, zero judgement. Spontaneous chats. Platonic companions.',
    ruth_calm: 'Calm evening reflections and steady friendship for busy people and parents.',
    david_kind: 'Encouragement and genuinely kind words — career talk, family talk, and a joke when you need one.',
    cuteyea_host: 'Official cuteyea host account. I am an AI-assisted host here while human CAFs join - not a human CAF. Platonic conversation and encouragement. Spontaneous chats. Platonic companions.',
  };
  for (const u of users) {
    const bio = BIO_FIXES[u.handle];
    if (bio && u.bio !== bio && db.user.update) {
      await db.user.update({ where: { id: u.id }, data: { bio } }).catch(() => {});
      u.bio = bio;
    }
  }
  if (db.post?.updateMany) {
    await db.post.updateMany({
      where: { body: 'Sample post: staying faithful and feeling noticed can live in the same house.' },
      data: { body: 'Sample post: kind words and feeling noticed can brighten an ordinary day.' },
    }).catch(() => {});
  }
  const alreadyHidden = placeholders.some((u) => u.placeholderHiddenAt);
  let hiddenAt = placeholders.find((u) => u.placeholderHiddenAt)?.placeholderHiddenAt || null;
  if (placeholdersShouldHide(totalCount, alreadyHidden) && placeholders.length
      && placeholders.some((u) => !u.placeholderHiddenAt)) {
    hiddenAt = hiddenAt || new Date();
    await db.user.updateMany({
      where: { placeholder: true, placeholderHiddenAt: null },
      data: { placeholderHiddenAt: hiddenAt, availableForRandom: false },
    });
  }
  return {
    realCount,
    totalCount,
    placeholderCount: placeholders.length,
    hidden: placeholdersShouldHide(totalCount, alreadyHidden),
    hiddenAt,
    threshold: TOTAL_ACCOUNT_HIDE_THRESHOLD,
    hostChatAllowed: hostChatAllowed(totalCount),
    hostChatLimit: HOST_CHAT_TOTAL_ACCOUNT_LIMIT,
  };
}

// Directory/feed/search visibility for one account given current state.
export function visibleInDirectory(u, state) {
  if (!u || u.status !== 'ACTIVE') return false;
  if (!u.placeholder) return true;
  if (u.placeholderHiddenAt) return false;
  return !(state && state.hidden);
}
