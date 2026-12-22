// P0 (Dec 21 2026): CAF suggested amount must not appear in public
// directory/profile/partner shapes; only self record + authenticated
// payment-sheet quote. Presence-online must stay cached/singleflight.
// Run: node --test tests/p0-price-presence.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('publicUser carries no priceCents; selfUser keeps own', () => {
  const auth = read('src/lib/auth.js');
  const pub = auth.slice(auth.indexOf('export const publicUser'), auth.indexOf('export const selfUser'));
  assert.ok(!pub.includes('priceCents:'), 'publicUser must not expose priceCents');
  const self = auth.slice(auth.indexOf('export const selfUser'));
  assert.ok(self.includes('priceCents: u.priceCents'));
});

test('random partner shape carries no priceCents', () => {
  const r = read('src/app/api/random/route.js');
  const shape = r.slice(r.indexOf('function shape'), r.indexOf('function chatClientId'));
  assert.ok(!/priceCents\s*:/.test(shape));
  assert.ok(shape.includes('messages: st.messages')); // offer cards ride messages, kept
});

test('cafs directory has no price filter to probe amounts', () => {
  const c = read('src/app/api/cafs/route.js');
  assert.ok(!c.includes('maxCents') || c.includes('IGNORED'));
  assert.ok(!/c\.priceCents\s*<=/.test(c));
});

test('subscribe quote is authenticated and read-only GET', () => {
  const s = read('src/app/api/subscribe/route.js');
  const get = s.slice(s.indexOf('export async function GET'), s.indexOf('export async function POST'));
  assert.ok(get.includes('currentUser()'));
  assert.ok(get.includes("status:401"));
  assert.ok(get.includes('priceCents: caf.priceCents'));
  assert.ok(!/createSubscription|db\.subscription\.(create|update)/.test(get));
});

test('static frontend fetches amount only in payment sheet', () => {
  const app = read('static/app.js');
  assert.ok(!app.includes('partner.priceCents'));
  assert.ok(!app.includes('data-price'));
  assert.ok(app.includes("api('/api/subscribe?handle='"));
  assert.ok(app.includes('ownPriceCents')); // CAF own settings still work
});

test('presence online is cached singleflight, no currentUser DB auth', () => {
  const p = read('src/app/api/presence/online/route.js');
  assert.ok(p.includes('CACHE_MS = 2500'));
  assert.ok(p.includes('inflight'));
  assert.ok(!p.includes('currentUser'));
  // GET stays read-only; POST is the browsing heartbeat (Dec 22).
  const get = p.slice(p.indexOf('export async function GET'), p.indexOf('export async function POST'));
  assert.ok(!/db\.\w+\.(create|update|upsert|delete)/.test(get));
  assert.ok(!get.includes('ensureParticipant()'));
  assert.ok(p.includes('export async function POST'));
  assert.ok(p.includes('ensureParticipant()'));
  // Never serve a stale snapshot: counts at most CACHE_MS old.
  assert.ok(!p.includes("cache: 'stale'"));
  assert.ok(p.includes('await inflight'));
});

test('HSTS present on api, next pages and static headers', () => {
  for (const f of ['src/middleware.js', 'next.config.mjs', 'static/_headers']) {
    assert.ok(read(f).includes('Strict-Transport-Security'), f);
    assert.ok(read(f).includes('max-age=31536000'), f);
  }
});

test('homepage: presence line hidden at zero, else xx online, xx in a chat + 7 labeled sample reviews', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('id="online-count"'));
  assert.equal((html.match(/class="review-card"/g) || []).length, 7);
  assert.ok(html.includes('<h2 class="reviews-title">Reviews</h2>'));
  assert.ok(html.includes('sample reviews fill'));
  for (const n of ['Tola', 'Maya', 'June', 'Ruth', 'Grace', 'Sam', 'Priya']) {
    assert.ok(html.includes(`<b>${n}</b>`), n);
  }
  assert.equal((html.match(/badge sample">Sample CAF/g) || []).length, 6);
  const app = read('static/app.js');
  assert.ok(app.includes('function wireReviews()'));
  assert.ok(app.includes("total + ' online, ' + inChat + ' in a chat</span>'"));
  assert.ok(app.includes('el.hidden = true'));
  assert.ok(!app.includes('No one online right now'));
  assert.ok(app.includes('goManual'));
  assert.ok(read('static/style.css').includes('.reviews-track.is-manual'));
});

test('homepage earn-as-CAF line with icon and underlined how-it-works link, no amounts', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('You can earn as a CAF. <a href="#/how-it-works">See how it works</a>'));
  assert.ok(html.includes('earn-caf-icon'));
  const css = read('static/style.css');
  assert.ok(/\.earn-caf a\{[^}]*text-decoration:underline/.test(css));
});

test('browsing heartbeat dequeues stale guest waiter (no match without Start)', () => {
  const p = read('src/app/api/presence/online/route.js');
  const post = p.slice(p.indexOf('export async function POST'));
  assert.ok(post.includes("!user && !participant.currentChatId"));
  assert.ok(post.includes("state: 'OFFLINE', wantsChat: false, available: false, queueSince: null"));
});
