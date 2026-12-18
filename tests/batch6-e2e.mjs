// Batch 6 E2E against a running API (local seeded DB or live QA accounts).
// Usage: CA_API=http://localhost:3100 QA_ADMIN_EMAIL=... QA_ADMIN_PASSWORD=... \
//        node tests/batch6-e2e.mjs
// Exercises: data export content (profile/posts/DMs/random/subs/tips/
// notifications/reports/check-ins; no password hashes, token hashes, Whop
// ids, partner emails or admin notes); deletion confirm flow (wrong handle
// 400, wrong password 401); admin deletion blocked 403 (when QA_ADMIN_*
// set — local only, never against the live admin); deletion cascade
// (login fails, old token dead, profile 404, posts gone, subscriptions
// cancelled, partner thread readable read-only as Deleted user, partner
// notifications anonymized, handle reserved against re-registration,
// email freed); audit log ACCOUNT_DELETE without the original handle.
// Every QA account created here is deleted by the end of the run.
// Passwords are generated per run and never printed.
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
async function call(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* keep {} */ }
  return { status: r.status, data, text, headers: r.headers };
}
const signup = (handle, role, extra = {}) => call('POST', '/api/auth/signup', {
  body: {
    email: `${handle}@qa.local`, password, handle,
    displayName: handle.replace(/_/g, ' '), role, adult: true, consent: true, ...extra,
  },
});
const deleteAccount = (token, handle, pw = password) =>
  call('POST', '/api/account/delete', { token, body: { confirmHandle: handle, password: pw } });

const cafH = `qa6_caf_${suffix}`, friendH = `qa6_fri_${suffix}`,
  friend2H = `qa6_fr2_${suffix}`, badH = `qa6_bad_${suffix}`;
console.log(`E2E base=${BASE} caf=@${cafH} friend=@${friendH} friend2=@${friend2H} bad=@${badH}`);

const caf = await signup(cafH, 'CAF', { priceCents: 1000 });
const friend = await signup(friendH, 'CLIENT');
const friend2 = await signup(friend2H, 'CLIENT');
const bad = await signup(badH, 'CLIENT');
check('signups pass', !!(caf.data.token && friend.data.token && friend2.data.token && bad.data.token),
  `statuses ${caf.status}/${friend.status}/${friend2.status}/${bad.status}`);
const [cafT, friendT, friend2T, badT] = [caf.data.token, friend.data.token, friend2.data.token, bad.data.token];

// Build up data: subscribe, DMs both ways, posts, tip, report, check-in.
let r = await call('POST', '/api/subscribe', { token: friendT, body: { handle: cafH, action: 'subscribe' } });
check('friend subscribes to CAF', r.status === 200 && r.data.status === 'ACTIVE');
r = await call('POST', '/api/subscribe', { token: friend2T, body: { handle: cafH, action: 'subscribe' } });
check('friend2 subscribes to CAF', r.status === 200);
await call('POST', '/api/messages', { token: friendT, body: { handle: cafH, body: 'Diary hello from friend QA6.' } });
await call('POST', '/api/messages', { token: cafT, body: { handle: friendH, body: 'Diary reply from CAF QA6.' } });
await call('POST', '/api/messages', { token: friend2T, body: { handle: cafH, body: 'Diary hello from friend2 QA6.' } });
const friendPost = await call('POST', '/api/posts', { token: friendT, body: { body: 'A kind QA6 post from friend.' } });
check('friend post created', friendPost.status === 200);
await call('POST', '/api/posts', { token: cafT, body: { body: 'A kind QA6 post from CAF.' } });
r = await call('POST', '/api/tip', {
  token: friendT,
  body: { handle: cafH, amountCents: 500, payerName: 'QA Friend', cardLast4: '4242' },
});
check('tip recorded (mock)', r.status === 200, `status ${r.status}`);
r = await call('POST', '/api/report', { token: friendT, body: { handle: badH, reason: 'QA6 report reason' } });
check('report filed', r.status === 200);
r = await call('POST', '/api/checkins', {
  token: cafT, body: { kind: 'CHECKIN', body: 'Surprise QA6 check-in, thinking of you.', audience: 'ALL' },
});
check('check-in sent to subscribers', r.status === 200 && r.data.delivered >= 2,
  `status ${r.status} delivered=${r.data.delivered}`);

// Random chat between friend and CAF (subscriber priority pairing).
await call('POST', '/api/random', { token: friendT, body: { action: 'start' } });
await call('POST', '/api/random', { token: cafT, body: { action: 'start' } });
let st = await call('GET', '/api/random', { token: friendT });
if (st.data.status !== 'chatting') {
  await new Promise((res) => setTimeout(res, 1500));
  st = await call('GET', '/api/random', { token: friendT });
}
check('random chat paired friend<->CAF', st.data.status === 'chatting' && st.data.partner?.handle === cafH,
  `status=${st.data.status} partner=${st.data.partner?.handle}`);
await call('POST', '/api/random', { token: friendT, body: { action: 'message', body: 'Random hello QA6.' } });
await call('POST', '/api/random', { token: cafT, body: { action: 'message', body: 'Random reply QA6.' } });
await call('POST', '/api/random', { token: friendT, body: { action: 'leave' } });
await call('POST', '/api/random', { token: cafT, body: { action: 'leave' } });

// --- export: friend ---
const unauth = await call('GET', '/api/account/export');
check('export unauthenticated -> 401', unauth.status === 401);
const exp = await call('GET', '/api/account/export', { token: friendT });
check('export ok + attachment filename', exp.status === 200
  && (exp.headers.get('content-disposition') || '').includes(`cuteyea-data-${friendH}-`),
  exp.headers.get('content-disposition') || '');
const d = exp.data;
check('export profile is own', d.profile?.handle === friendH && d.profile?.email === `${friendH}@qa.local`);
check('export posts include own post', (d.posts || []).some((p) => p.body.includes('QA6 post from friend')));
check('export DMs sent+received', (d.directMessages || []).some((m) => m.direction === 'sent' && m.body.includes('Diary hello from friend'))
  && (d.directMessages || []).some((m) => m.direction === 'received' && m.body.includes('Diary reply from CAF')));
check('export DM partner is handle/display only', (d.directMessages || []).every((m) => m.partner && !('email' in m.partner)));
check('export random chats include both sides', (d.randomChats || []).some((c) =>
  c.messages.some((m) => m.body.includes('Random hello')) && c.messages.some((m) => m.body.includes('Random reply'))));
check('export subscription as friend', (d.subscriptionsAsFriend || []).some((s) => s.caf?.handle === cafH && s.status === 'ACTIVE'));
check('export tip sent', (d.tipsSent || []).some((t) => t.recipientHandle === cafH && t.amountCents === 500));
check('export notifications present', (d.notifications || []).length >= 1);
check('export report filed', (d.reportsFiled || []).some((x) => x.reported?.handle === badH && x.reason.includes('QA6')));
check('export check-in received', (d.checkinsReceived || []).some((c) => c.body.includes('Surprise QA6')));
const expText = exp.text;
check('export has no password hash', !expText.includes('passwordHash') && !/\$2[aby]\$/.test(expText));
check('export has no token hashes/values', !expText.includes('tokenHash') && !expText.includes(friendT));
check('export has no Whop ids', !expText.includes('whopSubscriptionId') && !expText.includes('mock_subscr') && !expText.includes('mock_tip'));
check('export has no partner email', !expText.includes(`${cafH}@qa.local`));
check('export has no admin notes', !expText.includes('adminNote'));
check('export discloses mock payments', expText.includes('MOCK'));

// --- export: CAF side ---
const expCaf = await call('GET', '/api/account/export', { token: cafT });
check('CAF export subscriptions as CAF', (expCaf.data.subscriptionsAsCaf || []).length >= 2);
check('CAF export check-ins sent', (expCaf.data.checkinsSent || []).some((c) => c.body.includes('Surprise QA6')));
check('CAF export tips received', (expCaf.data.tipsReceived || []).some((t) => t.amountCents === 500));

// --- deletion confirm flow guards ---
r = await deleteAccount(friendT, 'wrong_handle');
check('delete wrong handle -> 400', r.status === 400, `status ${r.status}`);
r = await deleteAccount(friendT, friendH, 'wrong-password');
check('delete wrong password -> 401', r.status === 401, `status ${r.status}`);
r = await call('GET', '/api/me', { token: friendT });
check('account intact after failed deletions', r.data.user?.handle === friendH);

// --- admin cannot delete via UI/API (local seed admin only) ---
const adminEmail = process.env.QA_ADMIN_EMAIL, adminPassword = process.env.QA_ADMIN_PASSWORD;
let adminT = null;
if (adminEmail && adminPassword) {
  const admin = await call('POST', '/api/auth/login', { body: { email: adminEmail, password: adminPassword } });
  check('admin login', admin.status === 200 && admin.data.user?.role === 'ADMIN');
  adminT = admin.data.token;
  const adminHandle = admin.data.user?.handle;
  r = await deleteAccount(adminT, adminHandle, adminPassword);
  check('admin delete blocked -> 403', r.status === 403, `status ${r.status}`);
  r = await call('GET', '/api/me', { token: adminT });
  check('admin account intact', r.data.user?.role === 'ADMIN');
} else {
  skip('admin delete blocked', 'QA_ADMIN_EMAIL/QA_ADMIN_PASSWORD not set (never run against live admin)');
}

// --- delete friend: cascade ---
r = await deleteAccount(friendT, friendH);
check('friend deletion ok', r.status === 200 && r.data.deleted === true, `status ${r.status}`);
check('deletion cancelled subscriptions', r.data.subscriptionsCancelled >= 1,
  `cancelled=${r.data.subscriptionsCancelled}`);
r = await call('POST', '/api/auth/login', { body: { email: `${friendH}@qa.local`, password } });
check('login fails after deletion', r.status === 401, `status ${r.status}`);
r = await call('GET', '/api/me', { token: friendT });
check('old session token dead', r.data.user === null);
r = await call('GET', `/api/profile?handle=${friendH}`);
check('profile gone (404)', r.status === 404, `status ${r.status}`);
r = await call('GET', '/api/feed', { token: cafT });
check('friend post gone from feed', !(r.data.posts || []).some((p) => p.body.includes('QA6 post from friend')));

// Partner (CAF) view: thread anonymized + read-only, history kept.
r = await call('GET', '/api/conversations', { token: cafT });
const conv = (r.data.conversations || []).find((c) => c.partnerDeleted);
check('partner conversation shows Deleted user', !!conv && conv.displayName === 'Deleted user',
  conv ? `@${conv.handle} ${conv.displayName}` : 'no deleted conversation');
check('deleted conversation handle anonymized', !!conv && conv.handle.startsWith('deleted_') && conv.handle !== friendH);
if (conv) {
  const thread = await call('GET', `/api/messages?handle=${conv.handle}`, { token: cafT });
  check('partner thread read-only', thread.data.readOnly === true && thread.data.partnerDeleted === true);
  check('partner thread history kept', (thread.data.messages || []).some((m) => m.body.includes('Diary hello from friend'))
    && (thread.data.messages || []).some((m) => m.body.includes('Diary reply from CAF')));
  check('partner thread subscription cancelled', thread.data.subscriptionStatus === 'CANCELLED' && thread.data.subscribed === false);
  const send = await call('POST', '/api/messages', { token: cafT, body: { handle: conv.handle, body: 'Are you there?' } });
  check('sending to deleted account blocked', send.status === 403, `status ${send.status}`);
}
r = await call('GET', '/api/subscriptions', { token: cafT });
check('deleted friend no longer a subscriber', !(r.data.subscribers || []).some((s) => s.friend?.handle === friendH));
r = await call('GET', '/api/notifications', { token: cafT });
check('partner notifications anonymized', !(r.data.notifications || []).some((n) =>
  n.actorHandle === friendH || (n.title || '').includes(friendH.replace(/_/g, ' '))));

// Handle reserved, email freed.
r = await signup(friendH, 'CLIENT');
check('deleted handle cannot re-register', r.status === 409, `status ${r.status} ${r.data.error || ''}`);
const rejoinH = `qa6_rej_${suffix}`;
r = await call('POST', '/api/auth/signup', {
  body: {
    email: `${friendH}@qa.local`, password, handle: rejoinH,
    displayName: 'QA Rejoin', role: 'CLIENT', adult: true, consent: true,
  },
});
check('deleted email freed for rejoin', r.status === 200 && !!r.data.token, `status ${r.status}`);
if (r.data.token) {
  const del = await deleteAccount(r.data.token, rejoinH);
  check('rejoined QA account cleaned up', del.status === 200);
}

// --- delete CAF: friend2 partner view ---
r = await deleteAccount(cafT, cafH);
check('CAF deletion ok', r.status === 200 && r.data.deleted === true);
check('CAF deletion cancelled remaining subscription', r.data.subscriptionsCancelled >= 1,
  `cancelled=${r.data.subscriptionsCancelled}`);
r = await call('GET', `/api/profile?handle=${cafH}`);
check('CAF profile gone (404)', r.status === 404);
r = await call('GET', '/api/cafs');
check('deleted CAF out of directory', !(r.data.cafs || []).some((c) => c.handle === cafH));
r = await call('GET', '/api/subscriptions', { token: friend2T });
const deadSub = (r.data.subscriptions || []).find((s) => s.caf?.displayName === 'Deleted user');
check('friend2 subscription cancelled + anonymized', !!deadSub && deadSub.status === 'CANCELLED',
  deadSub ? `${deadSub.caf.handle} ${deadSub.status}` : 'missing');
if (deadSub) {
  const thread = await call('GET', `/api/messages?handle=${deadSub.caf.handle}`, { token: friend2T });
  check('friend2 thread read-only history', thread.data.readOnly === true
    && (thread.data.messages || []).some((m) => m.body.includes('Diary hello from friend2')));
}

// --- audit log (admin, local) ---
if (adminT) {
  const data = await call('GET', '/api/admin/data', { token: adminT });
  const entries = (data.data.auditLog || []).filter((a) => a.action === 'ACCOUNT_DELETE');
  check('audit log has ACCOUNT_DELETE entries', entries.length >= 2, `found ${entries.length}`);
  check('audit entries carry no original handle', entries.every((a) =>
    a.targetHandle !== friendH && a.targetHandle !== cafH
    && !(a.detail || '').includes(friendH) && !(a.detail || '').includes(cafH)));
  const deletedUsers = (data.data.users || []).filter((u) => u.status === 'DELETED');
  check('admin sees tombstones as Deleted user', deletedUsers.length >= 2
    && deletedUsers.every((u) => u.displayName === 'Deleted user' && !u.avatarData));
  if (deletedUsers.length) {
    const resurrect = await call('POST', '/api/admin/ban', {
      token: adminT, body: { handle: deletedUsers[0].handle, status: 'ACTIVE' },
    });
    check('admin cannot resurrect deleted account', resurrect.status === 409, `status ${resurrect.status}`);
  }
} else {
  skip('audit log checks', 'no QA admin (live run)');
}

// Cleanup remaining QA accounts.
for (const [token, handle] of [[friend2T, friend2H], [badT, badH]]) {
  const del = await deleteAccount(token, handle);
  check(`cleanup delete @${handle}`, del.status === 200, `status ${del.status}`);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURES'} (${skipped} skipped)`);
process.exit(failures ? 1 : 0);
