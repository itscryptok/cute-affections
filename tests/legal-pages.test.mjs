// Batch 6 legal-pages guard: Terms/Privacy/Refunds/Rules in the static app
// and the Next mirrors must stay accurate to built features — no
// "(prototype draft)" or stale mock-payment claims, real Whop payments
// disclosed, admin-reads + filter-delete
// + crisis 988 + platonic + self-registered/not-screened stated, export and
// deletion described, and no invented operator/refund/governing-law details.
// Run: node --test tests/legal-pages.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const pages = Object.fromEntries(['rules', 'terms', 'privacy', 'refund'].map((k) => [
  k, readFileSync(new URL(`../src/app/${k}/page.js`, import.meta.url), 'utf8'),
]));
const all = app + Object.values(pages).join('\n');

test('no prototype-draft legal titles remain', () => {
  assert.ok(!all.includes('(prototype draft)'));
  assert.ok(!all.includes('prototype draft'));
});

test('real Whop payments disclosed; no stale mock-payment claims', () => {
  for (const [name, src] of [['static', app], ...Object.entries(pages)]) {
    assert.match(src, /Whop checkout/i, name);
    assert.ok(!/payments are (currently )?mock|mock payments|mock checkout|labelled mock|before real payments begin/i.test(src), name);
  }
  assert.match(all, /never enter a full card number/i);
});

test('no old cheating/faithful/married positioning anywhere user-facing', () => {
  const files = ['static/app.js','static/index.html','static/about/index.html','static/how-it-works/index.html',
    'src/app/page.js','src/app/layout.js','src/app/chat/page.js','src/app/cafs/page.js','src/app/feed/page.js',
    'src/app/login/page.js','src/app/signup/page.js','src/app/u/[handle]/page.js',
    'src/lib/checkin-templates.js','src/lib/auth-tokens.js','prisma/seed.mjs','prisma/apply-placeholder-schema.mjs'];
  for (const f of files) {
    const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    assert.ok(!/cheating|faithful|married|spouse|emotionally distant/i.test(src), f);
  }
  assert.match(all, /Spontaneous chats/);
  assert.match(all, /[Pp]latonic companions/);
});

test('core safety facts stated', () => {
  assert.match(all, /Admins can read all messages/);
  assert.match(all, /not end-to-end encrypted/);
  assert.match(all, /988/);
  assert.match(all, /[Pp]latonic/);
  assert.match(all, /not screened/);
  assert.match(all, /self-registered/);
  assert.match(all, /blocked text is deleted/i);
});

test('export and deletion described accurately', () => {
  assert.match(all, /Download my data \(JSON\)/);
  assert.match(all, /immediate and irreversible/i);
  assert.match(all, /Deleted user/);
  assert.match(all, /handle is reserved/i);
  assert.match(all, /email address is freed/i);
  assert.match(all, /Admin accounts cannot be deleted/);
});

test('cancellation behaviour matches built app', () => {
  assert.match(all, /cancel anytime/i);
  assert.match(all, /end of the current period/i);
  assert.match(all, /undone before then/i);
});

test('no invented operator, refund or governing-law details', () => {
  assert.match(all, /being finalized/i);
  // No fabricated support email or governing-law jurisdiction.
  assert.ok(!/support@|hello@|legal@/i.test(all));
  assert.ok(!/governed by the laws of/i.test(all));
  assert.ok(!/pro-rated refund of|full refund within/i.test(all));
});

test('retention wording is honest interim', () => {
  assert.match(all, /kept while your account is active/i);
  assert.match(all, /retention schedule .* has not been set yet/i);
});
