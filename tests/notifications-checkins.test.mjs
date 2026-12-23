// Batch 4 unit tests: check-in templates, schedule parsing, notification types.
// Run: node --test tests/notifications-checkins.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKIN_TEMPLATES, templateById, parseScheduledFor } from '../src/lib/checkin-templates.js';
import { NOTIFICATION_TYPES } from '../src/lib/notification-types.js';
import { checkContact, crisisCheck, flagCheck } from '../src/lib/filter.js';

test('12 seeded templates: check-ins + gentle jokes, unique ids', () => {
  assert.equal(CHECKIN_TEMPLATES.length, 12);
  assert.equal(new Set(CHECKIN_TEMPLATES.map((t) => t.id)).size, 12);
  const kinds = new Set(CHECKIN_TEMPLATES.map((t) => t.kind));
  assert.deepEqual([...kinds].sort(), ['CHECKIN', 'JOKE']);
  assert.ok(CHECKIN_TEMPLATES.filter((t) => t.kind === 'JOKE').length >= 4);
  assert.ok(CHECKIN_TEMPLATES.filter((t) => t.kind === 'CHECKIN').length >= 4);
});

test('every template is platonic: passes contact filter, crisis and flag checks', () => {
  for (const t of CHECKIN_TEMPLATES) {
    assert.equal(checkContact(t.body).blocked, false, t.id);
    assert.equal(crisisCheck(t.body), false, t.id);
    assert.equal(flagCheck(t.body), null, t.id);
    assert.ok(t.body.length > 40 && t.body.length <= 1000, t.id);
  }
});

test('templateById resolves known ids only', () => {
  assert.equal(templateById('joke-coffee').kind, 'JOKE');
  assert.equal(templateById('nope'), null);
  assert.equal(templateById(undefined), null);
});

test('parseScheduledFor: empty = send now, future ok, past/too-far/invalid rejected', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  assert.deepEqual(parseScheduledFor(null, now), { date: null });
  assert.deepEqual(parseScheduledFor('', now), { date: null });
  const future = parseScheduledFor('2026-12-19T12:00:00.000Z', now);
  assert.equal(future.date.toISOString(), '2026-12-19T12:00:00.000Z');
  assert.match(parseScheduledFor('2026-12-18T11:00:00Z', now).error, /already past/);
  assert.match(parseScheduledFor('2027-06-01T12:00:00Z', now).error, /90 days/);
  assert.match(parseScheduledFor('not-a-date', now).error, /not a valid/);
});

test('notification types cover Batch 4 + admin chat/refund (Dec 23)', () => {
  assert.deepEqual([...NOTIFICATION_TYPES].sort(), [
    'ADMIN_MESSAGE', 'CHECKIN_RECEIVED', 'FAVORITE_ONLINE', 'NEW_DM', 'NEW_SUBSCRIBER',
    'OFFER_ACCEPTED', 'OFFER_DECLINED', 'OFFER_SUGGESTED', 'REFUND_NOTICE',
    'TIP_RECEIVED',
  ]);
});
