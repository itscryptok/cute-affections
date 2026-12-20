// Placeholder "Sample CAF" profiles (Dec 20 2026, owner order).
// Up to 10 honestly-labeled sample CAF profiles so the directory is not
// empty while real CAFs join. They are NOT real people: excluded from
// matching/online/subscribe/tip, login disabled, and protected by the
// placeholder flag so demo/QA cleanup never deletes them.
// Auto-hide: once REAL signed-up accounts reach 20 (total incl. the 10
// placeholders = 30), placeholders hide from directory/feed/search and
// stay hidden (placeholderHiddenAt is set once, never cleared).
export const PLACEHOLDER_LIMIT = 10;
export const REAL_SIGNUP_HIDE_THRESHOLD = 20;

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

// Pure threshold decision (unit-tested): hide once real signups reach the
// threshold; already-hidden stays hidden even if the count later drops.
export function placeholdersShouldHide(realCount, alreadyHidden) {
  return !!alreadyHidden || realCount >= REAL_SIGNUP_HIDE_THRESHOLD;
}

export const isPlaceholderVisible = (u) => !!u && !!u.placeholder && !u.placeholderHiddenAt;

// Server-side state check: counts real signups (excluding placeholder /
// QA / demo / host / admin), and if the threshold is reached stamps
// placeholderHiddenAt on every placeholder (once, permanent). Returns
// { realCount, placeholderCount, hidden, hiddenAt }. Safe to call on
// directory/feed/profile/signup/addy reads; never throws to the caller
// path that wraps it in .catch, and a missing column (pre-migration)
// resolves to "not hidden" via the caller's catch.
export async function placeholderState(db) {
  const users = await db.user.findMany({
    select: { handle: true, email: true, role: true, status: true, placeholder: true, placeholderHiddenAt: true },
  });
  const realCount = countRealSignups(users);
  const placeholders = users.filter((u) => u.placeholder);
  const alreadyHidden = placeholders.some((u) => u.placeholderHiddenAt);
  let hiddenAt = placeholders.find((u) => u.placeholderHiddenAt)?.placeholderHiddenAt || null;
  if (placeholdersShouldHide(realCount, alreadyHidden) && placeholders.length
      && placeholders.some((u) => !u.placeholderHiddenAt)) {
    hiddenAt = hiddenAt || new Date();
    await db.user.updateMany({
      where: { placeholder: true, placeholderHiddenAt: null },
      data: { placeholderHiddenAt: hiddenAt, availableForRandom: false },
    });
  }
  return {
    realCount,
    placeholderCount: placeholders.length,
    hidden: placeholdersShouldHide(realCount, alreadyHidden),
    hiddenAt,
    threshold: REAL_SIGNUP_HIDE_THRESHOLD,
  };
}

// Directory/feed/search visibility for one account given current state.
export function visibleInDirectory(u, state) {
  if (!u || u.status !== 'ACTIVE') return false;
  if (!u.placeholder) return true;
  if (u.placeholderHiddenAt) return false;
  return !(state && state.hidden);
}
