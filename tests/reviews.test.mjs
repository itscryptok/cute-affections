// Reviews (Dec 21 2026): validation, contact filter, carousel mix.
// Run: node --test tests/reviews.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { validateReviewInput, mixCarouselReviews } = await import('../src/lib/reviews.js');
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('valid review passes, whitespace normalized', () => {
  const r = validateReviewInput({ name: '  Tola  A ', rating: 5, body: '  Warm   chats with kind people everywhere. ' });
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Tola A');
  assert.equal(r.rating, 5);
});

test('rating must be 1-5, name and body required', () => {
  assert.equal(validateReviewInput({ name: 'Tola', rating: 0, body: 'long enough review text' }).ok, false);
  assert.equal(validateReviewInput({ name: 'Tola', rating: 6, body: 'long enough review text' }).ok, false);
  assert.equal(validateReviewInput({ name: 'T', rating: 5, body: 'long enough review text' }).ok, false);
  assert.equal(validateReviewInput({ name: 'Tola', rating: 5, body: 'short' }).ok, false);
  assert.equal(validateReviewInput({ name: 'Tola', rating: 5, body: 'x'.repeat(601) }).ok, false);
});

test('contact details blocked in name and body', () => {
  const a = validateReviewInput({ name: 'Tola', rating: 5, body: 'Find me on whatsapp for more chats please' });
  assert.equal(a.ok, false); assert.equal(a.status, 422);
  const b = validateReviewInput({ name: 'tola@example.com', rating: 5, body: 'Lovely warm conversations here daily' });
  assert.equal(b.ok, false); assert.equal(b.status, 422);
});

test('platonic-rule language is flagged for moderator, not auto-published', () => {
  const r = validateReviewInput({ name: 'Sam', rating: 5, body: 'Please date me, this was so romantic and sweet' });
  assert.equal(r.ok, true);
  assert.ok(r.flagReason);
});

test('carousel: real first, samples fill to 7, gone at 7 real', () => {
  const samples = ['s1','s2','s3','s4','s5','s6','s7'];
  assert.deepEqual(mixCarouselReviews([], samples), samples);
  assert.deepEqual(mixCarouselReviews(['r1','r2'], samples),
    ['r1','r2','s1','s2','s3','s4','s5']);
  assert.deepEqual(mixCarouselReviews(['r1','r2','r3','r4','r5','r6','r7','r8'], samples),
    ['r1','r2','r3','r4','r5','r6','r7']);
});

test('homepage heading User reviews, sample label only on sample cards, write link', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('<h2 class="reviews-title">User reviews</h2>'));
  assert.ok(html.includes('href="#/reviews">Write a review</a>'));
  assert.equal((html.match(/badge sample">Sample CAF/g) || []).length, 6);
  const app = read('static/app.js');
  assert.ok(app.includes('function viewReviews(seq)'));
  assert.ok(app.includes("path === '/reviews'"));
  assert.ok(app.includes('openCafReviewModal'));
  assert.ok(app.includes('data-money-icon="review"') || app.includes("data-money-icon=\\\"review\\\"") || app.includes('Review CAF'));
  assert.ok(app.includes("api('/api/reviews'"));
});

test('reviews API: pending moderation, dedupe, chat eligibility', () => {
  const route = read('src/app/api/reviews/route.js');
  assert.ok(route.includes('connectedToCaf'));
  assert.ok(route.includes('dedupeKey'));
  assert.ok(route.includes("status: 'PENDING'") || route.includes('PENDING'));
  const lib = read('src/lib/reviews.js');
  assert.ok(lib.includes("status\" = 'APPROVED'") || lib.includes("'APPROVED'"));
  const addy = read('static/addy/addy.js');
  assert.ok(addy.includes('renderReviews'));
  assert.ok(addy.includes('review-approve'));
});
