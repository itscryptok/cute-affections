// Batch 4 E2E against a running API (local or live QA accounts).
// Usage: CA_API=http://localhost:3100 node tests/batch4-e2e.mjs
// Creates throwaway QA accounts (unique suffix), exercises: subscribe ->
// NEW_SUBSCRIBER, DM unread/badge/read + NEW_DM, tip -> TIP_RECEIVED,
// offer suggest/decline/accept notifications (random chat pairing of the
// two QA users is best-effort: skipped with a note if they do not pair),
// check-in template send, custom send, selected audience, schedule +
// process-due delivery, cancel scheduled, opt-out stops delivery,
// contact-filter + crisis blocks, mark one/all notifications read.
// Prints PASS/FAIL lines and exits non-zero on any failure. Passwords are
// generated per run and never printed; set QA_SUFFIX to reuse a suffix.
import crypto from 'crypto';

const BASE = (process.env.CA_API || 'http://localhost:3100').replace(/\/+$/, '');
const suffix = process.env.QA_SUFFIX || crypto.randomBytes(3).toString('hex');
const password = 'Qa!' + crypto.randomBytes(9).toString('hex');
let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures += 1;
}
async function call(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}
const signup = (handle, role, extra = {}) => call('POST', '/api/auth/signup', {
  body: {
    email: `${handle}@qa.local`, password, handle,
    displayName: handle.replace(/_/g, ' '), role, adult: true, consent: true, ...extra,
  },
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cafH = `qa4_caf_${suffix}`, friendH = `qa4_fri_${suffix}`, friend2H = `qa4_fr2_${suffix}`;
console.log(`E2E base=${BASE} caf=@${cafH} friend=@${friendH} friend2=@${friend2H}`);

const caf = await signup(cafH, 'CAF', { priceCents: 1000 });
check('signup CAF', caf.status === 200 && caf.data.token, `status ${caf.status}`);
check('check-ins default ON for CAF', caf.data.user?.checkinsOptIn === true);
const friend = await signup(friendH, 'CLIENT');
const friend2 = await signup(friend2H, 'CLIENT');
check('signup friends', !!friend.data.token && !!friend2.data.token);
check('check-ins default ON for friend', friend.data.user?.checkinsOptIn === true);
const [cafT, friendT, friend2T] = [caf.data.token, friend.data.token, friend2.data.token];

// Subscribe both friends -> NEW_SUBSCRIBER for CAF.
for (const [t, name] of [[friendT, 'friend'], [friend2T, 'friend2']]) {
  const s = await call('POST', '/api/subscribe', { token: t, body: { handle: cafH, action: 'subscribe' } });
  check(`subscribe ${name}`, s.status === 200 && s.data.status === 'ACTIVE', `status ${s.status}`);
}
let notifs = await call('GET', '/api/notifications', { token: cafT });
check('NEW_SUBSCRIBER notifications x2',
  notifs.data.notifications?.filter((n) => n.type === 'NEW_SUBSCRIBER').length === 2);
check('CAF unreadNotifications badge = 2', notifs.data.unreadNotifications === 2,
  `got ${notifs.data.unreadNotifications}`);

// CAF DMs friend -> friend unread 1 + NEW_DM; conversations unreadCount.
await call('POST', '/api/messages', { token: cafT, body: { handle: friendH, body: 'Hello friend, diary is open.' } });
let conv = await call('GET', '/api/conversations', { token: friendT });
let row = conv.data.conversations?.find((c) => c.handle === cafH);
check('conversations unreadCount=1', row?.unreadCount === 1, `got ${row?.unreadCount}`);
check('conversations totalUnread=1', conv.data.totalUnread === 1);
let threads = await call('GET', '/api/messages', { token: friendT });
check('messages list unreadCount=1',
  threads.data.threads?.find((t) => t.partner?.handle === cafH)?.unreadCount === 1);
notifs = await call('GET', '/api/notifications', { token: friendT });
check('NEW_DM notification', notifs.data.notifications?.some((n) => n.type === 'NEW_DM'));
check('friend unreadMessages badge = 1', notifs.data.unreadMessages === 1);
// Opening the thread marks read.
const thread = await call('GET', `/api/messages?handle=${cafH}`, { token: friendT });
check('thread opens with message', thread.data.messages?.length >= 1);
conv = await call('GET', '/api/conversations', { token: friendT });
row = conv.data.conversations?.find((c) => c.handle === cafH);
check('unread cleared after opening thread', row?.unreadCount === 0 && conv.data.totalUnread === 0,
  `row=${row?.unreadCount} total=${conv.data.totalUnread}`);
// Friend replies -> CAF unread.
await call('POST', '/api/messages', { token: friendT, body: { handle: cafH, body: 'Thank you, that means a lot.' } });
conv = await call('GET', '/api/conversations', { token: cafT });
check('CAF unread from reply = 1', conv.data.totalUnread === 1, `got ${conv.data.totalUnread}`);

// Tip -> TIP_RECEIVED.
const tip = await call('POST', '/api/tip', {
  token: friendT, body: { handle: cafH, amountCents: 500, payerName: 'QA Friend', cardLast4: '4242' },
});
check('tip sent (mock)', tip.status === 200, `status ${tip.status}`);
notifs = await call('GET', '/api/notifications', { token: cafT });
check('TIP_RECEIVED notification', notifs.data.notifications?.some((n) => n.type === 'TIP_RECEIVED'));

// Check-in composer data: templates + subscribers.
let ck = await call('GET', '/api/checkins', { token: cafT });
check('12 templates served', ck.data.templates?.length === 12, `got ${ck.data.templates?.length}`);
check('subscribers listed for composer', ck.data.subscribers?.length === 2);

// Template send to ALL -> DM kind CHECKIN + CHECKIN_RECEIVED for both.
let send = await call('POST', '/api/checkins', {
  token: cafT, body: { templateId: 'checkin-morning', audience: 'ALL' },
});
check('template check-in delivered to 2', send.status === 200 && send.data.delivered === 2,
  `status ${send.status} delivered ${send.data.delivered}`);
let fThread = await call('GET', `/api/messages?handle=${cafH}`, { token: friendT });
check('check-in DM marked kind CHECKIN',
  fThread.data.messages?.some((m) => m.kind === 'CHECKIN'));
notifs = await call('GET', '/api/notifications', { token: friend2T });
check('CHECKIN_RECEIVED notification (friend2)',
  notifs.data.notifications?.some((n) => n.type === 'CHECKIN_RECEIVED'));

// Selected audience: only friend.
send = await call('POST', '/api/checkins', {
  token: cafT,
  body: { kind: 'JOKE', body: 'Why did the cookie go to the doctor? It felt crumby.', audience: 'SELECTED', recipientHandles: [friendH] },
});
check('selected joke delivered to 1', send.status === 200 && send.data.delivered === 1);
fThread = await call('GET', `/api/messages?handle=${cafH}`, { token: friendT });
check('joke DM marked kind JOKE', fThread.data.messages?.some((m) => m.kind === 'JOKE'));

// Filter blocks: contact details + crisis wording never broadcast.
send = await call('POST', '/api/checkins', {
  token: cafT, body: { kind: 'CHECKIN', body: 'Call me on whatsapp please', audience: 'ALL' },
});
check('contact filter blocks check-in (422 deleted)', send.status === 422 && send.data.deleted === true);
send = await call('POST', '/api/checkins', {
  token: cafT, body: { kind: 'CHECKIN', body: 'Sometimes I want to die, checking in', audience: 'ALL' },
});
check('crisis wording blocks check-in (422 crisis)', send.status === 422 && send.data.crisis === true);

// Schedule ~8s out, then process-due after it falls due.
const at = new Date(Date.now() + 8000).toISOString();
send = await call('POST', '/api/checkins', {
  token: cafT,
  body: { templateId: 'joke-coffee', audience: 'ALL', scheduledFor: at, timezone: 'America/Chicago' },
});
check('scheduled check-in accepted', send.status === 200 && send.data.scheduled === true
  && send.data.checkin?.status === 'SCHEDULED');
const scheduledId = send.data.checkin?.id;
const before = (await call('GET', `/api/messages?handle=${cafH}`, { token: friendT })).data.messages?.length;
await sleep(9000);
const proc = await call('POST', '/api/checkins', { token: friendT, body: { action: 'process-due' } });
check('process-due endpoint runs', proc.status === 200, `processed ${proc.data.processed}`);
const after = (await call('GET', `/api/messages?handle=${cafH}`, { token: friendT })).data.messages?.length;
check('scheduled joke delivered after due', after === before + 1, `${before} -> ${after}`);
ck = await call('GET', '/api/checkins', { token: cafT });
check('scheduled row now SENT',
  ck.data.checkins?.find((c) => c.id === scheduledId)?.status === 'SENT');

// Cancel a scheduled check-in.
send = await call('POST', '/api/checkins', {
  token: cafT,
  body: { templateId: 'checkin-proud', audience: 'ALL', scheduledFor: new Date(Date.now() + 3600e3).toISOString(), timezone: 'UTC' },
});
const cancelId = send.data.checkin?.id;
const cancel = await call('POST', '/api/checkins', { token: cafT, body: { action: 'cancel', id: cancelId } });
check('cancel scheduled check-in', cancel.status === 200 && cancel.data.checkin?.status === 'CANCELLED');

// Opt-out: friend2 opts out -> next ALL send skips them.
const patch = await call('PATCH', '/api/profile', { token: friend2T, body: { checkinsOptIn: false } });
check('friend2 opts out', patch.status === 200 && patch.data.user?.checkinsOptIn === false);
const f2Before = (await call('GET', `/api/messages?handle=${cafH}`, { token: friend2T })).data.messages?.length;
send = await call('POST', '/api/checkins', {
  token: cafT, body: { templateId: 'checkin-small-win', audience: 'ALL' },
});
check('opt-out skipped at delivery', send.data.delivered === 1 && send.data.skipped === 1,
  `delivered ${send.data.delivered} skipped ${send.data.skipped}`);
const f2After = (await call('GET', `/api/messages?handle=${cafH}`, { token: friend2T })).data.messages?.length;
check('opted-out friend got no new DM', f2After === f2Before, `${f2Before} -> ${f2After}`);
// Opt back in.
await call('PATCH', '/api/profile', { token: friend2T, body: { checkinsOptIn: true } });

// Offer notifications via random chat (best-effort pairing of QA pair).
// CAF + friend go available; if they pair, suggest -> decline -> suggest ->
// accept. If the matcher pairs someone else (live), note and skip.
async function random(token, body) { return call('POST', '/api/random', { token, body }); }
if (process.env.SKIP_OFFER) console.log('NOTE offer flow skipped via SKIP_OFFER');
else await random(cafT, { action: 'start' });
if (!process.env.SKIP_OFFER) await random(friendT, { action: 'start' });
await sleep(1500);
let st = process.env.SKIP_OFFER ? { data: {} } : await call('GET', '/api/random', { token: cafT });
if (!process.env.SKIP_OFFER && st.data.status === 'chatting' && st.data.partner?.handle === friendH) {
  await random(cafT, { action: 'suggest', priceCents: 2000 });
  notifs = await call('GET', '/api/notifications', { token: friendT });
  check('OFFER_SUGGESTED notification', notifs.data.notifications?.some((n) => n.type === 'OFFER_SUGGESTED'));
  st = await call('GET', '/api/random', { token: friendT });
  const offer = st.data.messages?.find((m) => m.kind === 'OFFER' && m.offerStatus === 'PENDING');
  await random(friendT, { action: 'decline-offer', offerId: offer?.id });
  notifs = await call('GET', '/api/notifications', { token: cafT });
  check('OFFER_DECLINED notification', notifs.data.notifications?.some((n) => n.type === 'OFFER_DECLINED'));
  await random(cafT, { action: 'suggest', priceCents: 2000 });
  st = await call('GET', '/api/random', { token: friendT });
  const offer2 = st.data.messages?.find((m) => m.kind === 'OFFER' && m.offerStatus === 'PENDING');
  await random(friendT, { action: 'accept-offer', offerId: offer2?.id });
  notifs = await call('GET', '/api/notifications', { token: cafT });
  check('OFFER_ACCEPTED notification', notifs.data.notifications?.some((n) => n.type === 'OFFER_ACCEPTED'));
} else {
  console.log(`NOTE offer-notification flow skipped: QA pair did not match (status=${st.data.status}, partner=${st.data.partner?.handle || 'none'})`);
}
await random(cafT, { action: 'leave' }).catch(() => {});
await random(friendT, { action: 'leave' }).catch(() => {});

// Mark one + all notifications read.
notifs = await call('GET', '/api/notifications', { token: cafT });
const firstUnread = notifs.data.notifications?.find((n) => !n.read);
if (firstUnread) {
  const r = await call('POST', '/api/notifications', { token: cafT, body: { action: 'read', id: firstUnread.id } });
  check('mark one read decrements badge',
    r.data.unreadNotifications === notifs.data.unreadNotifications - 1,
    `${notifs.data.unreadNotifications} -> ${r.data.unreadNotifications}`);
}
const all = await call('POST', '/api/notifications', { token: cafT, body: { action: 'read-all' } });
check('mark all read clears badge', all.data.unreadNotifications === 0);

// Presence carries badge counts.
const pres = await call('GET', '/api/presence', { token: friendT });
check('presence carries badge counts',
  typeof pres.data.unreadMessages === 'number' && typeof pres.data.unreadNotifications === 'number');

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL E2E CHECKS PASSED');
process.exit(failures ? 1 : 0);
