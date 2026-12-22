// Contact form (Dec 22 2026): visitors write to the cuteyea team via
// #/contact. Messages are stored in the ContactMessage table (created
// lazily with idempotent DDL in the shared emus-db / cute_affections
// schema — same pattern as AdminGate/Review, no new database) and read
// in /addy. An email notification also goes to hello@cuteyea.com when a
// mail provider is configured (see src/app/api/contact/route.js).
//
// Privacy: the sender's name/email/message are never exposed publicly
// and never written to server logs. No IP address is stored (rate
// limiting uses hashed keys only, src/lib/rate-limit.js).
//
// Contact filter: phone numbers, links, email addresses, handles and
// other-platform mentions are blocked in the name and message fields
// (same filter as chat). The email field itself is exempt — it is the
// one place an email address belongs, so the team can reply.
import crypto from 'crypto';
import { db } from './db.js';
import { checkContact } from './filter.js';

export const CONTACT_TOPICS = [
  'General question',
  'Account help',
  'Safety concern',
  'Payments & subscriptions',
  'CAF question',
  'Technical problem',
  'Report an issue',
  'Other',
];

export const CONTACT_FILTER_ERROR =
  'Please remove phone numbers, links, email addresses, handles and mentions of other platforms — your email belongs only in the email field above, so we can reply to you there.';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Pure validation (unit-tested): returns { ok, name, email, topic,
// message } or { ok:false, error, status?, field?, reason? }.
// `reason` is for server-side logging only (no excerpt), never returned
// to the sender.
export function validateContactInput(input = {}) {
  const name = String(input.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim().replace(/\s+/g, ' ');
  const email = String(input.email || '').trim().toLowerCase();
  const topic = String(input.topic || '').trim();
  const message = String(input.message || '')
    .replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  if (name.length < 2 || name.length > 80) {
    return { ok: false, error: 'Please add your name (2–80 characters).', field: 'name' };
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'Please add a valid email address so we can reply to you.', field: 'email' };
  }
  if (!CONTACT_TOPICS.includes(topic)) {
    return { ok: false, error: 'Please choose a topic.', field: 'topic' };
  }
  if (message.length < 10) {
    return { ok: false, error: 'Please write a little more (at least 10 characters).', field: 'message' };
  }
  if (message.length > 2000) {
    return { ok: false, error: 'Please keep your message to 2,000 characters or fewer.', field: 'message' };
  }
  // Contact filter on name + message. The email field is exempt by
  // design (validated as an address above, used only for the reply).
  for (const [field, text] of [['name', name], ['message', message]]) {
    const c = checkContact(text);
    if (c.blocked) {
      return { ok: false, error: CONTACT_FILTER_ERROR, status: 422, field, reason: c.reason };
    }
  }
  return { ok: true, name, email, topic, message };
}

let tableReady = null;
export function ensureContactTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await db.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "ContactMessage" (
          "id" TEXT NOT NULL,
          "name" TEXT NOT NULL,
          "email" TEXT NOT NULL,
          "topic" TEXT NOT NULL,
          "message" TEXT NOT NULL,
          "status" TEXT NOT NULL DEFAULT 'NEW',
          "emailNotified" BOOLEAN NOT NULL DEFAULT false,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ContactMessage_pkey" PRIMARY KEY ("id"))`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "ContactMessage_status_createdAt_idx"
           ON "ContactMessage" ("status", "createdAt")`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "ContactMessage_createdAt_idx"
           ON "ContactMessage" ("createdAt")`);
    })().catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

export async function storeContactMessage({ name, email, topic, message }) {
  await ensureContactTable();
  const id = crypto.randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO "ContactMessage" ("id","name","email","topic","message")
     VALUES ($1,$2,$3,$4,$5)`,
    id, name, email, topic, message);
  return id;
}

export async function markContactEmailNotified(id) {
  await ensureContactTable();
  await db.$executeRawUnsafe(
    `UPDATE "ContactMessage" SET "emailNotified" = true,
       "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`, id);
}

// Admin-only list for /addy (newest first). Never served publicly.
export async function listContactMessagesForAdmin(limit = 200) {
  await ensureContactTable().catch(() => null);
  const rows = await db.$queryRawUnsafe(
    `SELECT * FROM "ContactMessage" ORDER BY "createdAt" DESC LIMIT $1`,
    limit).catch(() => []);
  return rows.map((r) => ({
    id: r.id, name: r.name, email: r.email, topic: r.topic,
    message: r.message, status: r.status,
    emailNotified: !!r.emailNotified, createdAt: r.createdAt,
  }));
}
