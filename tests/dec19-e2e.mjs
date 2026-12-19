// Dec 19 2026 E2E: CAF-only tip/subscribe, dual role, priority matching,
// recipient ledger. Usage: CA_API=http://localhost:3100 node tests/dec19-e2e.mjs
import crypto from 'crypto';
const BASE = (process.env.CA_API || 'http://localhost:3100').replace(/\/+$/, '');
const suffix = process.env.QA_SUFFIX || crypto.randomBytes(3).toString('hex');
const password = 'Qa!' + crypto.randomBytes(9).toString('hex');
let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures += 1;
};
async function call(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const signup = (handle, role, extra = {}) => call('POST', '/api/auth/signup', {
  body: { email: `${handle}@qa.local`, password, handle, displayName: handle, role, adult: true, consent: true, ...extra },
});
const start = (t) => call('POST', '/api/random', { token: t, body: { action: 'start' } });
const act = (t, action) => call('POST', '/api/random', { token: t, body: { action } });
const poll = (t) => call('GET', '/api/random', { token: t });
const leaveAll = async (...ts) => { for (const t of ts) await act(t, 'leave'); };

const cafA = `d19_cafa_${suffix}`, cafB = `d19_cafb_${suffix}`, friend = `d19_fri_${suffix}`,
  dual = `d19_dual_${suffix}`, cafC = `d19_cafc_${suffix}`, cafD = `d19_cafd_${suffix}`,
  payer = `d19_pay_${suffix}`, cafE = `d19_cafe_${suffix}`, cafF = `d19_caff_${suffix}`;
console.log(`E2E base=${BASE} suffix=${suffix}`);
const A = await signup(cafA, 'CAF', { priceCents: 1000 });
const B = await signup(cafB, 'CAF', { priceCents: 2000 });
const F = await signup(friend, 'CLIENT');
const G = await signup(dual, 'CLIENT');
check('signups', [A, B, F, G].every((x) => x.data.token));
const [aT, bT, fT, gT] = [A.data.token, B.data.token, F.data.token, G.data.token];

// CAF-only + self-pay guards.
let r = await call('POST', '/api/tip', { token: fT, body: { handle: dual, amountCents: 500, payerName: 'QA', cardLast4: '4242' } });
check('tip to non-CAF Friend rejected 403', r.status === 403, `got ${r.status}`);
r = await call('POST', '/api/subscribe', { token: fT, body: { handle: dual, action: 'subscribe' } });
check('subscribe to non-CAF rejected 403', r.status === 403, `got ${r.status}`);
r = await call('POST', '/api/tip', { token: aT, body: { handle: cafA, amountCents: 500, payerName: 'QA', cardLast4: '4242' } });
check('self-tip rejected', r.status === 400, `got ${r.status}`);
r = await call('POST', '/api/subscribe', { token: aT, body: { handle: cafA, action: 'subscribe' } });
check('self-subscribe rejected', r.status === 400, `got ${r.status}`);

// Tip with idempotency -> one ledger row, one priority credit.
const idem = crypto.randomUUID();
const tipBody = { handle: cafA, amountCents: 500, payerName: 'QA', cardLast4: '4242', idempotencyKey: idem };
r = await call('POST', '/api/tip', { token: fT, body: tipBody });
check('tip to CAF ok + priority granted', r.status === 200 && r.data.priority === true && r.data.recipientHandle === cafA);
const dup = await call('POST', '/api/tip', { token: fT, body: tipBody });
check('duplicate tip idempotent', dup.data.duplicate === true && dup.data.tipId === r.data.tipId);
let subs = await call('GET', '/api/subscriptions', { token: fT });
check('ledger sent: 1 tip to recipient CAF', subs.data.ledgerSent?.filter((l) => l.type === 'TIP').length === 1 &&
  subs.data.ledgerSent[0].recipientHandle === cafA && subs.data.ledgerSent[0].payerHandle === friend &&
  subs.data.ledgerSent[0].mock === true);
check('tip priority pending in Subs', subs.data.priority?.tipCredits?.length === 1 &&
  subs.data.priority.tipCredits[0].handle === cafA);
subs = await call('GET', '/api/subscriptions', { token: aT });
check('CAF received ledger names payer', subs.data.ledgerReceived?.some((l) =>
  l.type === 'TIP' && l.payerHandle === friend && l.recipientHandle === cafA && l.amountCents === 500));

// Priority hold: CAF A offline, CAF B waiting generally -> F held, then skip.
await start(bT);
r = await start(fT);
check('tip payer held for priority CAF (not general match)', r.data.status === 'waiting' && r.data.priority?.type === 'TIP',
  JSON.stringify({ status: r.data.status, priority: r.data.priority, partner: r.data.partner?.handle }));
r = await act(fT, 'skip-priority');
check('skip priority matches generally (CAF B)', r.data.status === 'chatting' && r.data.partner?.handle === cafB);
subs = await call('GET', '/api/subscriptions', { token: fT });
check('tip credit retained after skip', subs.data.priority?.tipCredits?.length === 1);
await leaveAll(fT, bT);

// Next login/chat entry: priority match consumes credit.
await start(aT);
r = await start(fT);
check('priority match to tipped CAF A', r.data.status === 'chatting' && r.data.partner?.handle === cafA &&
  r.data.partner?.isCaf === true);
subs = await call('GET', '/api/subscriptions', { token: fT });
check('tip credit consumed after actual match', subs.data.priority?.tipCredits?.length === 0);
await leaveAll(fT, aT);

// Subscription priority ranks/holds; duplicate subscribe = one ledger row.
r = await call('POST', '/api/subscribe', { token: fT, body: { handle: cafA, action: 'subscribe', idempotencyKey: crypto.randomUUID() } });
check('subscribe CAF A', r.status === 200 && r.data.status === 'ACTIVE');
r = await call('POST', '/api/subscribe', { token: fT, body: { handle: cafA, action: 'subscribe', idempotencyKey: crypto.randomUUID() } });
check('duplicate subscribe guarded', r.data.duplicate === true);
subs = await call('GET', '/api/subscriptions', { token: fT });
check('one subscription ledger row', subs.data.ledgerSent?.filter((l) => l.type === 'SUBSCRIPTION').length === 1);
check('subscription priority listed', subs.data.priority?.subscriptions?.some((x) => x.handle === cafA));
await start(bT);
r = await start(fT);
check('subscriber held for subscribed CAF', r.data.status === 'waiting' && r.data.priority?.type === 'SUBSCRIPTION');
await start(aT);
r = await poll(fT);
check('subscriber matched to subscribed CAF when online', r.data.status === 'chatting' && r.data.partner?.handle === cafA &&
  r.data.partner?.subscribed === true);
await leaveAll(fT, aT, bT);

// Dual role: Friend becomes CAF, still tips/subscribes others; CAF tips CAF.
r = await call('PATCH', '/api/profile', { token: gT, body: { becomeCaf: true, priceCents: 3000 } });
check('Friend becomes CAF same account', r.status === 200 && r.data.user?.role === 'CAF' && r.data.user?.priceCents === 3000,
  `got ${r.status} ${JSON.stringify(r.data.user?.role)}`);
r = await call('POST', '/api/tip', { token: gT, body: { handle: cafA, amountCents: 300, payerName: 'QA', cardLast4: '4242', idempotencyKey: crypto.randomUUID() } });
check('new CAF still tips another CAF', r.status === 200 && r.data.priority === true);
r = await call('POST', '/api/subscribe', { token: gT, body: { handle: cafB, action: 'subscribe' } });
check('new CAF still subscribes to another CAF', r.status === 200 && r.data.status === 'ACTIVE');
r = await call('POST', '/api/tip', { token: aT, body: { handle: cafB, amountCents: 300, payerName: 'QA', cardLast4: '4242', idempotencyKey: crypto.randomUUID() } });
check('CAF tips another CAF', r.status === 200 && r.data.recipientHandle === cafB);

// CAF-CAF random match (dual role).
const C = await signup(cafC, 'CAF', { priceCents: 1000 });
const D = await signup(cafD, 'CAF', { priceCents: 1000 });
await start(C.data.token);
r = await start(D.data.token);
check('CAF matched with CAF', r.data.status === 'chatting' && r.data.partner?.handle === cafC && r.data.partner?.isCaf === true);
await leaveAll(C.data.token, D.data.token);

// Block overrides priority; credit retained; general match instead.
const P = await signup(payer, 'CLIENT');
const E = await signup(cafE, 'CAF', { priceCents: 1000 });
const FF = await signup(cafF, 'CAF', { priceCents: 1000 });
await call('POST', '/api/tip', { token: P.data.token, body: { handle: cafE, amountCents: 500, payerName: 'QA', cardLast4: '4242', idempotencyKey: crypto.randomUUID() } });
await call('POST', '/api/report', { token: P.data.token, body: { handle: cafE, reason: 'QA block', block: true } });
await start(E.data.token);
r = await start(P.data.token);
check('blocked priority payer not matched to blocked CAF', r.data.status === 'waiting');
await start(FF.data.token);
r = await poll(P.data.token);
check('block overrides priority, general match', r.data.status === 'chatting' && r.data.partner?.handle === cafF,
  JSON.stringify({ status: r.data.status, partner: r.data.partner?.handle }));
subs = await call('GET', '/api/subscriptions', { token: P.data.token });
check('blocked priority credit retained', subs.data.priority?.tipCredits?.length === 1);
await leaveAll(P.data.token, E.data.token, FF.data.token);

console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS');
process.exit(failures ? 1 : 0);
