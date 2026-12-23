// Admin <-> CAF one-on-one chat + refund awareness (Dec 23 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  refundNoticeBody, refundReference, adminChatTargetProblem,
  adminMessageProblem, isAdminUser, MAX_ADMIN_MESSAGE_CHARS,
} from '../src/lib/admin-chat.js';
import { NOTIFICATION_TYPES } from '../src/lib/notification-types.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('refund notice explains amount, reversal, privacy, reply path', () => {
  const body = refundNoticeBody({ amountCents: 500, netCents: 400, type: 'TIP', ledgerId: 'ledger_abc12345678' });
  assert.match(body, /refund update so you are not caught by surprise/);
  assert.match(body, /\$5\.00 tip/);
  assert.match(body, /full \$5\.00 has been returned to the payer/);
  assert.match(body, /80% share.*\$4\.00, before Whop processing fees.*reversed/);
  assert.match(body, /not being charged anything extra/);
  assert.match(body, /do not share who paid/);
  assert.match(body, /reply to this message/);
  assert.ok(body.includes(refundReference('ledger_abc12345678')));
  const sub = refundNoticeBody({ amountCents: 1000, netCents: 800, type: 'SUBSCRIPTION', ledgerId: 'x12345678' });
  assert.match(sub, /\$10\.00 subscription payment/);
});

test('only real CAFs can be messaged; placeholders/deleted/non-CAF rejected', () => {
  assert.equal(adminChatTargetProblem({ role: 'CAF', status: 'ACTIVE', placeholder: false }), null);
  assert.equal(adminChatTargetProblem({ role: 'CAF', status: 'SUSPENDED', placeholder: false }), null);
  assert.match(adminChatTargetProblem(null), /not found/);
  assert.match(adminChatTargetProblem({ role: 'CAF', status: 'ACTIVE', placeholder: true }), /Sample CAF/);
  assert.match(adminChatTargetProblem({ role: 'CAF', status: 'DELETED' }), /deleted/);
  assert.match(adminChatTargetProblem({ role: 'CLIENT', status: 'ACTIVE' }), /not a CAF/);
  assert.match(adminChatTargetProblem({ role: 'ADMIN', status: 'ACTIVE' }), /not a CAF/);
});

test('admin message validation + notification types registered', () => {
  assert.match(adminMessageProblem(''), /Write a message/);
  assert.match(adminMessageProblem('   '), /Write a message/);
  assert.equal(adminMessageProblem('Hello CAF'), null);
  assert.match(adminMessageProblem('x'.repeat(MAX_ADMIN_MESSAGE_CHARS + 1)), /under/);
  assert.ok(NOTIFICATION_TYPES.includes('ADMIN_MESSAGE'));
  assert.ok(NOTIFICATION_TYPES.includes('REFUND_NOTICE'));
  assert.equal(isAdminUser({ role: 'ADMIN' }), true);
  assert.equal(isAdminUser({ role: 'CAF' }), false);
  assert.equal(isAdminUser(null), false);
});

test('/addy chat API is admin-session gated and audit-logged (source)', () => {
  const route = read('src/app/api/addy/chat/route.js');
  assert.equal((route.match(/addySession\(req\)/g) || []).length, 2);
  assert.ok(route.includes("status: 401"));
  assert.ok(route.includes("'ADMIN_MESSAGE'"));
  assert.ok(route.includes('sendAdminMessage'));
  const lib = read('src/lib/admin-chat.js');
  assert.ok(lib.includes("kind: ADMIN_MESSAGE_KIND"));
  assert.ok(lib.includes("link: `#/messages/${admin.handle}`"));
  // Refund notice dedupe by reference.
  assert.ok(lib.includes('body: { contains: ref }'));
  assert.ok(lib.includes('duplicate: true'));
});

test('refund paths notify the CAF: /addy action + Whop webhook (source)', () => {
  const action = read('src/app/api/addy/action/route.js');
  assert.ok(action.includes('notifyCafOfRefund(ledger)'));
  assert.ok(action.includes('cafNotified'));
  const webhook = read('src/app/api/webhooks/whop/route.js');
  assert.ok(webhook.includes('notifyCafOfRefund(ledger)'));
  assert.ok(webhook.includes("'refund-reconciled'"));
});

test('CAF can read/reply to admin thread without subscription (source)', () => {
  const messages = read('src/app/api/messages/route.js');
  assert.ok(messages.includes('const adminThread = isAdminUser(other) || isAdminUser(u)'));
  assert.ok(messages.includes('if(!adminThread && !(await dmAllowed'));
  assert.ok(messages.includes('isAdminPartner: isAdminUser(other)'));
  assert.ok(messages.includes('isAdminPartner:true, dmUnlocked:true'));
  // Replies to admin do not create notifications on the system account.
  assert.ok(messages.includes('if(!isAdminUser(other)) await notify'));
  const conv = read('src/app/api/conversations/route.js');
  assert.ok(conv.includes("m.kind === 'ADMIN' ? 'admin' : 'dm'"));
  assert.ok(conv.includes("isAdminPartner: other.role === 'ADMIN'"));
});

test('admin UI tab + CAF UI wiring present, no /addy link on public site (source)', () => {
  const addy = read('static/addy/addy.js');
  assert.ok(addy.includes("cafchat: 'CAF chat'"));
  assert.ok(addy.includes('data-message-caf'));
  assert.ok(addy.includes('data-message-user'));
  assert.ok(addy.includes("post('/api/addy/chat'"));
  assert.ok(addy.includes('Refund heads-up template'));
  assert.ok(addy.includes('The CAF has been messaged in CAF chat'));
  const app = read('static/app.js');
  assert.ok(app.includes("m.kind === 'ADMIN'"));
  assert.ok(app.includes('Cuteyea Admin'));
  assert.ok(app.includes('ADMIN_MESSAGE'));
  assert.ok(app.includes('REFUND_NOTICE'));
  assert.ok(app.includes('isAdminPartner'));
  assert.ok(!app.includes('href="#/addy') && !app.includes('href="/addy')); // redirect exists, no public link
  assert.ok(!read('static/index.html').includes('/addy'));
});
