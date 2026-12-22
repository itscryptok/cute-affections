// Contact form (Dec 22 2026): validation, contact filter (email field
// exempt), rate-limit presets, /addy wiring, privacy (no public/log
// exposure of sender details), links + /contact redirect.
// Run: node --test tests/contact.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { validateContactInput, CONTACT_TOPICS } = await import('../src/lib/contact.js');
const { LIMITS } = await import('../src/lib/rate-limit.js');
const { scrubText } = await import('../src/lib/monitoring.js');
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const good = {
  name: '  Tola  A ', email: ' Tola@Example.com ',
  topic: 'Account help',
  message: 'I cannot sign in to my account since yesterday, please help.',
};

test('valid message passes, name/email normalized', () => {
  const r = validateContactInput(good);
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Tola A');
  assert.equal(r.email, 'tola@example.com');
  assert.equal(r.topic, 'Account help');
  assert.ok(CONTACT_TOPICS.includes('Safety concern'));
});

test('name, email, topic, message all validated', () => {
  assert.equal(validateContactInput({ ...good, name: 'T' }).field, 'name');
  assert.equal(validateContactInput({ ...good, name: 'x'.repeat(81) }).field, 'name');
  assert.equal(validateContactInput({ ...good, email: 'not-an-email' }).field, 'email');
  assert.equal(validateContactInput({ ...good, email: 'a@b' }).field, 'email');
  assert.equal(validateContactInput({ ...good, email: '' }).field, 'email');
  assert.equal(validateContactInput({ ...good, topic: 'Spam topic' }).field, 'topic');
  assert.equal(validateContactInput({ ...good, topic: '' }).field, 'topic');
  assert.equal(validateContactInput({ ...good, message: 'short' }).field, 'message');
  assert.equal(validateContactInput({ ...good, message: 'x'.repeat(2001) }).field, 'message');
  assert.equal(validateContactInput({}).ok, false);
});

test('contact filter blocks phone/links/platforms/email in message', () => {
  for (const message of [
    'Call me on 555 123 4567 about my account please',
    'Message me on whatsapp about this account issue',
    'See https://example.com for the screenshot of it',
    'My other address is tola2@example.com, write there',
    'Find me at @tola_handle on the other app please',
  ]) {
    const r = validateContactInput({ ...good, message });
    assert.equal(r.ok, false, message);
    assert.equal(r.status, 422, message);
    assert.equal(r.field, 'message', message);
  }
  const inName = validateContactInput({ ...good, name: 'tola@example.com' });
  assert.equal(inName.ok, false);
  assert.equal(inName.field, 'name');
});

test('email field itself is exempt from the contact filter', () => {
  // The sender address (incl. a platform-looking domain) is fine in the
  // email field — it is only format-validated, never filter-blocked.
  const r = validateContactInput({ ...good, email: 'tola@whatsapp.example.com' });
  assert.equal(r.ok, true);
});

test('rate limits: IP + email buckets exist and are abuse-only', () => {
  assert.equal(LIMITS.contactIp.bucket, 'contact-ip');
  assert.equal(LIMITS.contactEmail.bucket, 'contact-email');
  assert.ok(LIMITS.contactIp.limit <= 20 && LIMITS.contactEmail.limit <= 10);
  const route = read('src/app/api/contact/route.js');
  assert.ok(route.includes('dbHit(LIMITS.contactIp'));
  assert.ok(route.includes('dbHit(LIMITS.contactEmail'));
  assert.ok(route.includes('clientIp(req)'));
});

test('API: store first, email notify hello@ with reply-to, honeypot', () => {
  const route = read('src/app/api/contact/route.js');
  assert.ok(route.includes('storeContactMessage'));
  assert.ok(route.includes("'hello@cuteyea.com'"));
  assert.ok(route.includes('replyTo: input.email'));
  assert.ok(route.includes('redactLog: true'));
  assert.ok(route.includes('body.company')); // honeypot
  assert.ok(route.includes('Thank you — your message has been sent.'));
  // sender details never logged / never in the success response
  assert.ok(!route.includes('console.log'));
  const lib = read('src/lib/contact.js');
  assert.ok(lib.includes('CREATE TABLE IF NOT EXISTS'));
  assert.ok(lib.includes('ContactMessage'));
  assert.ok(!lib.includes('console.'));
  // mailer supports reply-to on both providers + redacted unconfigured log
  const mailer = read('src/lib/mailer.js');
  assert.ok(mailer.includes('reply_to: replyTo'));
  assert.ok(mailer.includes('redactLog'));
  // log scrubber redacts email addresses
  assert.ok(!scrubText('send to tola@example.com failed').includes('tola@example.com'));
});

test('frontend: #/contact view, route, links, /contact redirect, footer', () => {
  const app = read('static/app.js');
  assert.ok(app.includes('function viewContact(seq, issueMode)'));
  assert.ok(app.includes("path === '/contact'"));
  assert.ok(app.includes("post('/api/contact', payload)"));
  assert.ok(app.includes('Message sent'));
  assert.ok(app.includes("location.pathname === '/contact'"));
  // links: About safety card, About menu, Terms, policy-links nav
  assert.ok((app.match(/#\/contact/g) || []).length >= 5);
  const html = read('static/index.html');
  assert.ok(html.includes('<a href="#/contact">Contact</a></footer>'));
  const redirect = read('static/contact/index.html');
  assert.ok(redirect.includes('/#/contact'));
  assert.ok(redirect.includes('https://cuteyea.com/contact'));
  // footer stays one line on phones: nowrap + smaller clamp
  const css = read('static/style.css');
  assert.ok(/\.site-footer\{[^}]*white-space:nowrap/.test(css));
  assert.ok(css.includes('clamp(8px,2.42vw,12px)'));
});

test('/addy: contact list is admin-gated data + tab', () => {
  const data = read('src/app/api/addy/data/route.js');
  assert.ok(data.includes('listContactMessagesForAdmin'));
  assert.ok(data.includes('contactMessages'));
  assert.ok(data.includes('status: 401')); // existing addySession gate
  const addy = read('static/addy/addy.js');
  assert.ok(addy.includes('renderContact'));
  assert.ok(addy.includes('Contact messages'));
  assert.ok(addy.includes('data.contactMessages'));
});

test('report an issue: homepage below Share, menu, route, topic, /addy issues tab', () => {
  const html = read('static/index.html');
  const shareAt = html.indexOf('id="share-app"');
  const reportAt = html.indexOf('href="#/report-issue"');
  assert.ok(reportAt > shareAt, 'Report an issue sits below Share this app');
  assert.ok(html.includes('<span>Report an issue</span>'));
  const app = read('static/app.js');
  assert.ok(app.includes("path === '/report-issue') viewContact(seq, true)"));
  assert.ok(app.includes('<a href="#/report-issue">Report an issue</a></nav>'), 'menu list entry');
  assert.ok(app.includes('<a href="#" data-action="share-app">Share this app</a>'), 'share in menu list');
  assert.ok(app.includes("action === 'share-app'"), 'menu share handler');
  assert.ok(app.includes("'Report an issue'"));
  assert.ok(app.includes('Issue reported'));
  assert.ok(validateContactInput({ name: 'Ada Lovelace', email: 'ada@example.com',
    topic: 'Report an issue', message: 'The slider would not move on my phone.' }).ok);
  const addy = read('static/addy/addy.js');
  assert.ok(addy.includes("'issues'"));
  assert.ok(addy.includes('Reported issues'));
  assert.ok(addy.includes("m.topic === 'Report an issue'"));
  assert.ok(addy.includes("m.topic !== 'Report an issue'"), 'contact tab excludes issues');
  assert.ok(addy.includes('Flagged / reported users'), 'moderation tab distinct label');
  assert.ok(addy.includes('Separate from Flagged / reported users'));
  const redirect = read('static/report-issue/index.html');
  assert.ok(redirect.includes('/#/report-issue'));
});
