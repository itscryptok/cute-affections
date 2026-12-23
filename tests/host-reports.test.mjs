// /host reports mirror + Host 500 cutoff (owner Dec 22 2026).
// Run: node --test tests/host-reports.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const { redactReportText, buildFlaggedReports, hostReportsPayload } =
  await import('../src/lib/reports.js');
const { HOST_CHAT_TOTAL_ACCOUNT_LIMIT, hostChatAllowed, TOTAL_ACCOUNT_HIDE_THRESHOLD } =
  await import('../src/lib/placeholder.js');
const { pairScore } = await import('../src/lib/matching.js');

test('host cutoff is 500 total accounts; placeholder hide stays 50', () => {
  assert.equal(HOST_CHAT_TOTAL_ACCOUNT_LIMIT, 500);
  assert.equal(TOTAL_ACCOUNT_HIDE_THRESHOLD, 50);
  assert.equal(hostChatAllowed(499), true);
  assert.equal(hostChatAllowed(500), false);
  assert.equal(hostChatAllowed(501), false);
});

test('matching: Host pair blocked at cutoff, even with subscription priority', () => {
  const guest = { id: 'g', kind: 'ANON', role: 'CLIENT', handle: null, userId: null };
  const host = { id: 'h', kind: 'USER', role: 'CAF', handle: 'cuteyea_host', userId: 'u-host' };
  const friend = { id: 'f', kind: 'USER', role: 'CLIENT', handle: 'fri', userId: 'u-fri' };
  assert.equal(pairScore(guest, host, [], [], Date.now(), { hostChatAllowed: false }), null);
  assert.equal(pairScore(friend, host, [{ clientId: 'u-fri', cafId: 'u-host' }], [],
    Date.now(), { hostChatAllowed: false }), null);
  assert.equal(pairScore(guest, host, [], [], Date.now(), { hostChatAllowed: true }), 5);
  assert.equal(pairScore(guest, friend, [], [], Date.now(), { hostChatAllowed: false }), 4); // Friend ranks Guest last (Dec 23 order)
});

test('redaction scrubs email, phone, link, handle', () => {
  const out = redactReportText(
    'mail me at ada@example.com or +1 555 123 4567, see https://x.example/a, @ada_handle');
  assert.ok(!out.includes('ada@example.com'));
  assert.ok(!out.includes('555'));
  assert.ok(!out.includes('x.example'));
  assert.ok(!out.includes('@ada_handle'));
  assert.ok(out.includes('[email hidden]'));
});

test('host payload: issues only, sender hidden, flagged redacted, no internal ids', () => {
  const flagged = buildFlaggedReports({
    reports: [{
      id: 'r1', reason: 'rude, mail x@y.example', status: 'OPEN', adminNote: 'secret note',
      createdAt: new Date('2026-12-22T10:00:00Z'),
      reporter: { handle: 'ada', displayName: 'Ada', role: 'CLIENT', email: 'ada@example.com' },
      reported: { handle: 'bob', displayName: 'Bob', role: 'CAF', email: 'bob@example.com' },
    }],
    randomReports: [], flaggedDms: [], flaggedRandom: [], flaggedPosts: [],
    person: (u) => u && ({ handle: u.handle, displayName: u.displayName, role: u.role, kind: 'human' }),
    participantPerson: () => null,
  });
  const payload = hostReportsPayload({
    contactMessages: [
      { id: 'c1', name: 'Ada', email: 'ada@example.com', topic: 'Report an issue',
        message: 'Slider stuck, call 555 123 4567', status: 'NEW', createdAt: new Date() },
      { id: 'c2', name: 'Ada', email: 'ada@example.com', topic: 'General question',
        message: 'Hello there, general question here', status: 'NEW', createdAt: new Date() },
    ],
    flagged,
    gate: { totalAccounts: 13, hostChatAllowed: true, hostChatLimit: 500 },
  });
  assert.equal(payload.issues.length, 1);
  assert.equal(payload.issues[0].sender, 'hidden');
  const json = JSON.stringify(payload);
  assert.ok(!json.includes('ada@example.com') && !json.includes('bob@example.com'));
  assert.ok(!json.includes('555') && !json.includes('secret note'));
  assert.ok(!json.includes('chatId') && !json.includes('participantId') && !json.includes('anonId'));
  assert.equal(payload.flaggedUsers[0].reported.handle, 'bob');
  assert.equal(payload.counts.newIssues, 1);
  assert.equal(payload.counts.openFlaggedUsers, 1);
});

test('/host page: noindex, no login, sections; nothing links to /host or /addy', () => {
  const html = read('static/host/index.html');
  assert.ok(html.includes('noindex,nofollow'));
  assert.ok(html.includes('/host/host.js'));
  const js = read('static/host/host.js');
  assert.ok(js.includes('/api/host/reports'));
  assert.ok(js.includes('Reported issues'));
  assert.ok(js.includes('Flagged / reported users'));
  assert.ok(!js.includes('/addy'));
  for (const f of ['static/index.html', 'static/app.js', 'static/sitemap.xml',
    'static/about/index.html', 'static/how-it-works/index.html']) {
    const body = read(f);
    assert.ok(!body.includes('href="/host"') && !body.includes("href='/host'"), f);
    assert.ok(!body.includes('#/host'), f);
  }
  const route = read('src/app/api/host/reports/route.js');
  assert.ok(route.includes('hostReportsPayload'));
  assert.ok(route.includes('noindex, nofollow'));
  assert.ok(route.includes('no-store'));
  assert.ok(!route.includes('addySession'), 'no login gate by owner order');
  const addy = read('src/app/api/addy/data/route.js');
  assert.ok(addy.includes('buildFlaggedReports'), 'addy and host share one builder');
  assert.ok(addy.includes('status: 401'), 'addy stays login-gated');
});

test('server gate wired: random, presence, matcher, host helper', () => {
  assert.ok(read('src/lib/random.js').includes('hostChatGate'));
  assert.ok(read('src/lib/random.js').includes('hostChatAllowed: gate.allowed'));
  assert.ok(read('src/app/api/random/route.js').includes('hostRetired'));
  assert.ok(read('src/app/api/presence/route.js').includes('hostRetired'));
  assert.ok(read('host-caf/host_caf.py').includes('/api/host/reports'));
  assert.ok(read('host-caf/host_caf.py').includes('hostRetired'));
  assert.ok(read('static/app.js').includes('stops joining chats once total accounts reach 500'));
});

/* Resend email usage alert at 80/day (owner Dec 23 2026) */
const { buildEmailUsage, getEmailUsage, EMAIL_ALERT_AT, EMAIL_DAILY_LIMIT } =
  await import('../src/lib/reports.js');

test('email usage: counts verification + reset + contact; alert at 80/day', () => {
  assert.equal(EMAIL_ALERT_AT, 80);
  assert.equal(EMAIL_DAILY_LIMIT, 100);
  const ok = buildEmailUsage({ verificationToday: 79 });
  assert.equal(ok.today.total, 79);
  assert.equal(ok.today.verification, 79);
  assert.equal(ok.alert, false);
  assert.equal(ok.level, 'ok');
  assert.equal(ok.remainingToday, 21);
  const warn = buildEmailUsage({
    verificationToday: 70, passwordResetToday: 6, contactToday: 4,
    verificationMonth: 900, passwordResetMonth: 50, contactMonth: 25,
  });
  assert.equal(warn.today.total, 80);
  assert.equal(warn.alert, true);
  assert.equal(warn.level, 'warning');
  assert.equal(warn.month.total, 975);
  assert.match(warn.message, /80 of 100/);
  assert.match(warn.message, /70 verification/);
  const crit = buildEmailUsage({ verificationToday: 100 });
  assert.equal(crit.alert, true);
  assert.equal(crit.level, 'critical');
  assert.equal(crit.remainingToday, 0);
  assert.match(crit.message, /may be blocked/);
});

test('email usage: getEmailUsage counts AuthToken verification rows (UTC day/month)', async () => {
  const calls = [];
  const fakeDb = {
    authToken: { count: async ({ where }) => {
      calls.push(where);
      if (where.purpose === 'VERIFY_EMAIL') {
        return where.createdAt.gte.getUTCDate() === 1 ? 300 : 85;
      }
      return 2;
    } },
    contactMessage: { count: async () => 1 },
  };
  const usage = await getEmailUsage(fakeDb, new Date('2026-12-23T12:00:00Z'));
  assert.equal(usage.today.verification, 85);
  assert.equal(usage.today.total, 88);
  assert.equal(usage.alert, true);
  assert.equal(usage.month.verification, 300);
  assert.ok(calls.some((w) => w.purpose === 'VERIFY_EMAIL'
    && w.createdAt.gte.toISOString() === '2026-12-23T00:00:00.000Z'));
  assert.ok(calls.some((w) => w.purpose === 'VERIFY_EMAIL'
    && w.createdAt.gte.toISOString() === '2026-12-01T00:00:00.000Z'));
  // DB failure fails soft to zero, never breaks /host or /addy.
  const broken = { authToken: { count: async () => { throw new Error('db down'); } } };
  const zero = await getEmailUsage(broken, new Date('2026-12-23T12:00:00Z'));
  assert.equal(zero.today.total, 0);
  assert.equal(zero.alert, false);
});

test('email usage wired into /host payload + page and /addy overview', () => {
  const payload = hostReportsPayload({
    contactMessages: [], flagged: [], gate: null,
    emailUsage: buildEmailUsage({ verificationToday: 81 }),
  });
  assert.equal(payload.emailUsage.alert, true);
  assert.equal(payload.counts.emailToday, 81);
  assert.equal(payload.counts.emailVerificationToday, 81);
  assert.equal(payload.counts.emailAlert, true);
  assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(JSON.stringify(payload.emailUsage)), 'no addresses in usage payload');
  const hostJs = read('static/host/host.js');
  assert.ok(hostJs.includes('Email (Resend)'));
  assert.ok(hostJs.includes('verification today'));
  assert.ok(read('src/app/api/host/reports/route.js').includes('getEmailUsage'));
  assert.ok(read('src/app/api/addy/data/route.js').includes('emailUsage'));
  assert.ok(read('static/addy/addy.js').includes('Resend emails today'));
});
