// Batch 5 E2E against a running API (local seeded DB or live QA accounts).
// Usage: CA_API=http://localhost:3100 QA_ADMIN_EMAIL=... QA_ADMIN_PASSWORD=... \
//        node tests/batch5-e2e.mjs
// Exercises: normal signup/login/post/DM/subscribe/tip still pass under the
// new rate limits; report -> moderation queue OPEN -> note -> resolve ->
// reopen -> dismiss; flagged post hide (leaves feed) -> restore -> remove
// -> restore; flag clear; ban/unban/suspend/reinstate + avatar approve/
// remove all land in the audit log; repeat-offender counts; logout revokes
// the token (401 after); change-password revokes other tokens; expired
// token 401 (crafted with QA_SESSION_SECRET when provided, local only);
// login lockout burst -> 429 + retryAfter; post burst -> 429 (local only,
// QA_BURST=1, creates many posts); security headers on API responses.
// Admin checks are skipped with a note when QA_ADMIN_* are not set (live:
// the admin password lives only in Render env). Passwords are generated
// per run and never printed.
import crypto from 'crypto';

const BASE = (process.env.CA_API || 'http://localhost:3100').replace(/\/+$/, '');
const suffix = process.env.QA_SUFFIX || crypto.randomBytes(3).toString('hex');
const password = 'Qa!' + crypto.randomBytes(9).toString('hex');
let failures = 0, skipped = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures += 1;
}
function skip(name, why) { console.log(`SKIP ${name} — ${why}`); skipped += 1; }
async function call(method, path, { token, body, headers } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, headers: r.headers };
}
const signup = (handle, role, extra = {}) => call('POST', '/api/auth/signup', {
  body: {
    email: `${handle}@qa.local`, password, handle,
    displayName: handle.replace(/_/g, ' '), role, adult: true, consent: true, ...extra,
  },
});

const cafH = `qa5_caf_${suffix}`, friendH = `qa5_fri_${suffix}`, badH = `qa5_bad_${suffix}`;
console.log(`E2E base=${BASE} caf=@${cafH} friend=@${friendH} bad=@${badH}`);

// --- headers on API responses ---
const health = await call('GET', '/api/health');
check('health ok', health.status === 200);
check('API CSP header (strict, JSON-only)', (health.headers.get('content-security-policy') || '').includes("default-src 'none'"));
check('API nosniff header', health.headers.get('x-content-type-options') === 'nosniff');
check('API frame-deny header', health.headers.get('x-frame-options') === 'DENY');
check('API referrer header', !!health.headers.get('referrer-policy'));

// --- normal use still passes under rate limits ---
const caf = await signup(cafH, 'CAF', { priceCents: 1000 });
const friend = await signup(friendH, 'CLIENT');
const bad = await signup(badH, 'CLIENT');
check('signups pass', !!caf.data.token && !!friend.data.token && !!bad.data.token,
  `statuses ${caf.status}/${friend.status}/${bad.status}`);
check('new token format (5 parts, expiring)', caf.data.token.split('.').length === 5);
let [cafT, friendT, badT] = [caf.data.token, friend.data.token, bad.data.token];

const sub = await call('POST', '/api/subscribe', { token: friendT, body: { handle: cafH, action: 'subscribe' } });
check('subscribe passes', sub.status === 200 && sub.data.status === 'ACTIVE');
const dm = await call('POST', '/api/messages', { token: friendT, body: { handle: cafH, body: 'Hello, diary open.' } });
check('DM passes', dm.status === 200, `status ${dm.status}`);
const tip = await call('POST', '/api/tip', {
  token: friendT, body: { handle: cafH, amountCents: 500, payerName: 'QA Friend', cardLast4: '4242' },
});
check('tip passes (mock)', tip.status === 200, `status ${tip.status}`);
const post = await call('POST', '/api/posts', { token: cafT, body: { body: 'A kind word for today.' } });
check('normal post passes, unflagged', post.status === 200 && !post.data.post?.flagged);
// Flagged post (scam pattern) + contact-filter attempt for offender counts.
// QA_LIVE_SAFE=1 (live runs): do not leave a flagged scam-pattern post in
// the public feed; the flagged-post flow is covered locally with admin.
let flaggedPostId = null;
if (process.env.QA_LIVE_SAFE === '1') {
  skip('flagged post creation', 'QA_LIVE_SAFE=1 (covered locally)');
} else {
  const flaggedPost = await call('POST', '/api/posts', { token: badT, body: { body: 'send money by gift card please' } });
  check('flagged post created + flagged', flaggedPost.status === 200 && flaggedPost.data.post?.flagged === true);
  flaggedPostId = flaggedPost.data.post?.id;
}
const attempt = await call('POST', '/api/posts', { token: badT, body: { body: 'find me on whatsapp' } });
check('contact-filter attempt blocked 422', attempt.status === 422);

// --- report -> queue ---
const rep = await call('POST', '/api/report', { token: friendT, body: { handle: badH, reason: 'QA report: scam post' } });
check('report created', rep.status === 200);
const rep2 = await call('POST', '/api/report', { token: cafT, body: { handle: badH, reason: 'QA report 2' } });
check('second report created', rep2.status === 200);

// --- session: logout revokes current token only ---
const login2 = await call('POST', '/api/auth/login', { body: { email: `${friendH}@qa.local`, password } });
check('second login ok', login2.status === 200 && !!login2.data.token);
const friendT2 = login2.data.token;
const out = await call('POST', '/api/auth/logout', { token: friendT2, body: {} });
check('logout ok', out.status === 200);
const meRevoked = await call('GET', '/api/me', { token: friendT2 });
check('revoked token after logout -> no user', meRevoked.data.user === null);
const dmRevoked = await call('POST', '/api/messages', { token: friendT2, body: { handle: cafH, body: 'replay?' } });
check('revoked token on authed route -> 401', dmRevoked.status === 401, `status ${dmRevoked.status}`);
const meAlive = await call('GET', '/api/me', { token: friendT });
check('other session still valid after logout elsewhere', meAlive.data.user?.handle === friendH);

// --- session: change password revokes other tokens, keeps this one fresh ---
const newPassword = 'Qa2!' + crypto.randomBytes(9).toString('hex');
const chg = await call('POST', '/api/auth/change-password', {
  token: friendT, body: { currentPassword: password, newPassword },
});
check('change-password ok + fresh token', chg.status === 200 && !!chg.data.token, `status ${chg.status}`);
const meOld = await call('GET', '/api/me', { token: friendT });
check('pre-change token revoked', meOld.data.user === null);
friendT = chg.data.token;
const meNew = await call('GET', '/api/me', { token: friendT });
check('fresh token works', meNew.data.user?.handle === friendH);
const badChg = await call('POST', '/api/auth/change-password', {
  token: friendT, body: { currentPassword: 'wrong-password', newPassword: 'whatever123' },
});
check('change-password wrong current -> 401', badChg.status === 401);

// --- expired token (crafted locally when the secret is known) ---
if (process.env.QA_SESSION_SECRET) {
  const me = await call('GET', '/api/me', { token: cafT });
  const exp = Math.floor(Date.now() / 1000) - 3600;
  const payload = `${me.data.user.id}.0.${exp}.deadbeefcafe`;
  const sig = crypto.createHmac('sha256', process.env.QA_SESSION_SECRET).update(payload).digest('hex');
  const expired = await call('POST', '/api/posts', {
    token: `${payload}.${sig}`, body: { body: 'from an expired token' },
  });
  check('expired token -> 401', expired.status === 401, `status ${expired.status}`);
  // Legacy token (Batch 2-4 format) still works and gets refreshed via /api/me.
  const legacyPayload = `${me.data.user.id}.0`;
  const legacySig = crypto.createHmac('sha256', process.env.QA_SESSION_SECRET).update(legacyPayload).digest('hex');
  const legacyMe = await call('GET', '/api/me', { token: `${legacyPayload}.${legacySig}` });
  check('legacy token accepted', legacyMe.data.user?.handle === cafH);
  check('legacy token refreshed to new format', !!legacyMe.data.token && legacyMe.data.token.split('.').length === 5);
} else {
  skip('expired/legacy token crafting', 'QA_SESSION_SECRET not set (live secret stays in Render env)');
}

// --- login lockout burst ---
let lockStatus = 0, lockBody = {};
for (let i = 0; i < 8; i++) {
  const r = await call('POST', '/api/auth/login', { body: { email: `${badH}@qa.local`, password: 'wrong-' + i } });
  lockStatus = r.status; lockBody = r.data;
  if (r.status === 429) break;
}
check('login burst -> 429 lockout', lockStatus === 429, `status ${lockStatus}`);
check('429 carries retryAfter', typeof lockBody.retryAfter === 'number' && lockBody.retryAfter > 0,
  `retryAfter=${lockBody.retryAfter}`);
const lockedCorrect = await call('POST', '/api/auth/login', { body: { email: `${badH}@qa.local`, password } });
check('correct password still locked during lockout', lockedCorrect.status === 429, `status ${lockedCorrect.status}`);

// --- post burst (local only: creates ~30 posts) ---
if (process.env.QA_BURST === '1') {
  let burstStatus = 0, burstBody = {};
  for (let i = 0; i < 40; i++) {
    const r = await call('POST', '/api/posts', { token: cafT, body: { body: `burst post ${i}` } });
    burstStatus = r.status; burstBody = r.data;
    if (r.status === 429) break;
  }
  check('post burst -> 429', burstStatus === 429, `status ${burstStatus}`);
  check('post 429 carries retryAfter', typeof burstBody.retryAfter === 'number' && burstBody.retryAfter > 0);
} else {
  skip('post burst', 'QA_BURST!=1 (avoid flooding the live feed)');
}

// --- admin moderation flow ---
const adminEmail = process.env.QA_ADMIN_EMAIL, adminPassword = process.env.QA_ADMIN_PASSWORD;
if (adminEmail && adminPassword) {
  const admin = await call('POST', '/api/auth/login', { body: { email: adminEmail, password: adminPassword } });
  check('admin login', admin.status === 200 && admin.data.user?.role === 'ADMIN', `status ${admin.status}`);
  const adminT = admin.data.token;

  let data = await call('GET', '/api/admin/data', { token: adminT });
  check('admin data loads', data.status === 200);
  const myReports = (data.data.reports || []).filter(r => r.reportedHandle === badH);
  check('reports in queue as OPEN', myReports.length >= 2 && myReports.every(r => r.status === 'OPEN'),
    `found ${myReports.length}`);
  const offender = (data.data.repeatOffenders || []).find(o => o.handle === badH);
  check('repeat-offender counts (reports+attempts+flags)',
    !!offender && offender.reports >= 2 && offender.filterAttempts >= 1 && offender.flags >= 1,
    offender ? JSON.stringify(offender) : 'missing');
  check('flagged post in moderation queue',
    (data.data.moderationQueue?.posts || []).some(p => p.id === flaggedPostId && p.flagged));

  const reportId = myReports[0].id;
  let r = await call('POST', '/api/admin/moderation', {
    token: adminT, body: { action: 'report-note', kind: 'report', id: reportId, note: 'QA note: watching this account' },
  });
  check('admin note saved', r.status === 200 && r.data.adminNote?.includes('QA note'));
  r = await call('POST', '/api/admin/moderation', {
    token: adminT, body: { action: 'report-resolve', kind: 'report', id: reportId, note: 'QA resolved' },
  });
  check('report resolved', r.status === 200 && r.data.status === 'RESOLVED');
  r = await call('POST', '/api/admin/moderation', {
    token: adminT, body: { action: 'report-reopen', kind: 'report', id: reportId },
  });
  check('report reopened', r.status === 200 && r.data.status === 'OPEN');
  r = await call('POST', '/api/admin/moderation', {
    token: adminT, body: { action: 'report-dismiss', kind: 'report', id: myReports[1].id, note: 'QA dismiss' },
  });
  check('second report dismissed', r.status === 200 && r.data.status === 'DISMISSED');
  const openOnly = await call('GET', '/api/admin/data?status=OPEN', { token: adminT });
  check('queue status filter (OPEN excludes dismissed)',
    !(openOnly.data.reports || []).some(x => x.id === myReports[1].id));

  // Flagged post: hide -> leaves feed -> restore -> remove -> restore.
  const feedHas = async () => {
    const f = await call('GET', '/api/feed', { token: friendT });
    return (f.data.posts || []).some(p => p.id === flaggedPostId);
  };
  check('flagged post visible in feed before moderation', await feedHas());
  r = await call('POST', '/api/admin/moderation', { token: adminT, body: { action: 'post-hide', id: flaggedPostId, note: 'QA hide' } });
  check('post hidden', r.status === 200 && r.data.moderationStatus === 'HIDDEN');
  check('hidden post leaves feed', !(await feedHas()));
  r = await call('POST', '/api/admin/moderation', { token: adminT, body: { action: 'post-restore', id: flaggedPostId } });
  check('post restored', r.status === 200 && r.data.moderationStatus === 'VISIBLE');
  check('restored post back in feed', await feedHas());
  r = await call('POST', '/api/admin/moderation', { token: adminT, body: { action: 'post-remove', id: flaggedPostId } });
  check('post removed', r.status === 200 && r.data.moderationStatus === 'REMOVED');
  check('removed post leaves feed', !(await feedHas()));
  r = await call('POST', '/api/admin/moderation', { token: adminT, body: { action: 'post-restore', id: flaggedPostId } });
  check('removed post restorable', r.status === 200 && r.data.moderationStatus === 'VISIBLE');

  // Ban / suspend / reinstate / unban + audit.
  r = await call('POST', '/api/admin/ban', { token: adminT, body: { handle: badH, status: 'SUSPENDED', note: 'QA suspend' } });
  check('suspend ok', r.status === 200 && r.data.status === 'SUSPENDED');
  r = await call('POST', '/api/admin/ban', { token: adminT, body: { handle: badH, status: 'ACTIVE' } });
  check('reinstate ok', r.status === 200 && r.data.status === 'ACTIVE');
  r = await call('POST', '/api/admin/ban', { token: adminT, body: { handle: badH, status: 'BANNED', note: 'QA ban' } });
  check('ban ok', r.status === 200 && r.data.status === 'BANNED');
  const meBanned = await call('GET', '/api/me', { token: badT });
  check('banned user token dead', meBanned.data.user === null);
  r = await call('POST', '/api/admin/ban', { token: adminT, body: { handle: badH, status: 'ACTIVE' } });
  check('unban ok', r.status === 200 && r.data.status === 'ACTIVE');
  const meUnbannedOldToken = await call('GET', '/api/me', { token: badT });
  check('pre-ban token does not resurrect after unban', meUnbannedOldToken.data.user === null);

  // Avatar approve/remove audit (upload a 1px PNG via profile PATCH).
  const png1px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const up = await call('PATCH', '/api/profile', { token: cafT, body: { avatarDataUrl: png1px } });
  check('avatar upload ok', up.status === 200, `status ${up.status} ${JSON.stringify(up.data).slice(0, 120)}`);
  r = await call('POST', '/api/admin/avatar', { token: adminT, body: { handle: cafH, action: 'approve', note: 'QA approve' } });
  check('avatar approve ok', r.status === 200 && r.data.avatarStatus === 'APPROVED');
  r = await call('POST', '/api/admin/avatar', { token: adminT, body: { handle: cafH, action: 'remove', note: 'QA remove' } });
  check('avatar remove ok', r.status === 200 && r.data.avatarStatus === 'REMOVED');

  data = await call('GET', '/api/admin/data', { token: adminT });
  const actions = (data.data.auditLog || []).map(a => a.action);
  for (const expected of ['REPORT_NOTE', 'REPORT_RESOLVE', 'REPORT_REOPEN', 'REPORT_DISMISS',
    'POST_HIDE', 'POST_RESTORE', 'POST_REMOVE', 'SUSPEND', 'REINSTATE', 'BAN', 'UNBAN',
    'AVATAR_APPROVE', 'AVATAR_REMOVE']) {
    check(`audit log contains ${expected}`, actions.includes(expected));
  }
  const nonAdmin = await call('POST', '/api/admin/moderation', {
    token: friendT, body: { action: 'post-hide', id: flaggedPostId },
  });
  check('non-admin moderation -> 403', nonAdmin.status === 403);
} else {
  skip('admin moderation flow', 'QA_ADMIN_EMAIL/QA_ADMIN_PASSWORD not set');
}

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURES'} (${skipped} skipped)`);
process.exit(failures ? 1 : 0);
