// Reviews (owner Dec 21 2026): site reviews + CAF reviews.
// Every review starts PENDING and only publishes after admin approval
// in /addy. Contact details are blocked by the same filter as chat
// (never stored); romantic/therapy/scam language is flagged for the
// moderator. Platonic rules apply to review text too.
// Table is created lazily with idempotent DDL (shared emus-db, no new
// DB), same pattern as PresenceActivity/AdminGate.
import crypto from 'crypto';
import { db } from './db.js';
import { checkContact, flagCheck, DELETED_NOTICE } from './filter.js';

let tableReady = null;
export function ensureReviewTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await db.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "Review" (
          "id" TEXT NOT NULL,
          "kind" TEXT NOT NULL,
          "cafId" TEXT,
          "cafHandle" TEXT,
          "authorUserId" TEXT,
          "authorAnonId" TEXT,
          "authorName" TEXT NOT NULL,
          "rating" INTEGER NOT NULL,
          "body" TEXT NOT NULL,
          "status" TEXT NOT NULL DEFAULT 'PENDING',
          "chatId" TEXT,
          "dedupeKey" TEXT NOT NULL,
          "flagReason" TEXT,
          "adminNote" TEXT,
          "moderatedBy" TEXT,
          "moderatedAt" TIMESTAMP(3),
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "Review_pkey" PRIMARY KEY ("id"))`);
      await db.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "Review_dedupeKey_key" ON "Review" ("dedupeKey")`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "Review_kind_status_createdAt_idx" ON "Review" ("kind", "status", "createdAt")`);
      await db.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "Review_cafId_status_createdAt_idx" ON "Review" ("cafId", "status", "createdAt")`);
    })().catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

export const REVIEW_KINDS = ['SITE', 'CAF'];

// Pure validation (unit-tested): returns { ok, name, rating, body } or
// { ok:false, error, status?, field? }.
export function validateReviewInput(input = {}) {
  const name = String(input.name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const body = String(input.body || input.text || '').trim().replace(/\s+/g, ' ');
  const rating = Number(input.rating);
  if (name.length < 2) return { ok: false, error: 'Please add your name (2–40 characters).', field: 'name' };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { ok: false, error: 'Please choose a rating from 1 to 5 stars.', field: 'rating' };
  }
  if (body.length < 10) return { ok: false, error: 'Please write a little more (at least 10 characters).', field: 'body' };
  if (body.length > 600) return { ok: false, error: 'Please keep your review to 600 characters or fewer.', field: 'body' };
  for (const [field, text] of [['name', name], ['body', body]]) {
    const c = checkContact(text);
    if (c.blocked) return { ok: false, error: DELETED_NOTICE, status: 422, field, reason: c.reason };
  }
  return { ok: true, name, rating, body, flagReason: flagCheck(body) || flagCheck(name) || null };
}

// Carousel mix (unit-tested): approved real reviews first, sample
// reviews fill the remaining spots up to `total`; once real reviews
// reach `total`, samples are gone entirely.
export function mixCarouselReviews(real, samples, total = 7) {
  const realList = (real || []).slice(0, total);
  if (realList.length >= total) return realList;
  return [...realList, ...(samples || []).slice(0, total - realList.length)];
}

const publicReview = (r) => ({
  id: r.id, kind: r.kind, name: r.authorName, rating: r.rating, body: r.body,
  cafHandle: r.cafHandle || null, createdAt: r.createdAt, sample: false,
});

export async function listApprovedReviews({ kind = 'SITE', cafId = null, limit = 50 } = {}) {
  await ensureReviewTable();
  const rows = cafId
    ? await db.$queryRawUnsafe(
        `SELECT * FROM "Review" WHERE "kind" = 'CAF' AND "cafId" = $1 AND "status" = 'APPROVED'
         ORDER BY "createdAt" DESC LIMIT $2`, cafId, limit)
    : await db.$queryRawUnsafe(
        `SELECT * FROM "Review" WHERE "kind" = $1 AND "status" = 'APPROVED'
         ORDER BY "createdAt" DESC LIMIT $2`, kind, limit);
  return rows.map(publicReview);
}

export async function listReviewsForAdmin(limit = 200) {
  await ensureReviewTable().catch(() => null);
  const rows = await db.$queryRawUnsafe(
    `SELECT * FROM "Review"
     ORDER BY CASE WHEN "status" = 'PENDING' THEN 0 ELSE 1 END, "createdAt" DESC
     LIMIT $1`, limit).catch(() => []);
  return rows.map((r) => ({
    id: r.id, kind: r.kind, cafHandle: r.cafHandle, authorName: r.authorName,
    authorUserId: r.authorUserId, authorAnonId: r.authorAnonId,
    rating: r.rating, body: r.body, status: r.status, chatId: r.chatId,
    flagReason: r.flagReason, adminNote: r.adminNote,
    moderatedBy: r.moderatedBy, moderatedAt: r.moderatedAt, createdAt: r.createdAt,
  }));
}

// Insert a PENDING review, or resubmit over a REJECTED one. A live
// PENDING/APPROVED review with the same dedupeKey is a duplicate.
export async function submitReview(row) {
  await ensureReviewTable();
  const existing = await db.$queryRawUnsafe(
    'SELECT "id","status" FROM "Review" WHERE "dedupeKey" = $1 LIMIT 1', row.dedupeKey);
  if (existing[0] && existing[0].status !== 'REJECTED') {
    return { duplicate: true, status: existing[0].status, id: existing[0].id };
  }
  if (existing[0]) {
    await db.$executeRawUnsafe(
      `UPDATE "Review" SET "authorName" = $1, "rating" = $2, "body" = $3,
         "status" = 'PENDING', "chatId" = $4, "flagReason" = $5,
         "adminNote" = NULL, "moderatedBy" = NULL, "moderatedAt" = NULL,
         "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = $6`,
      row.authorName, row.rating, row.body, row.chatId || null,
      row.flagReason || null, existing[0].id);
    return { duplicate: false, status: 'PENDING', id: existing[0].id, resubmitted: true };
  }
  const id = crypto.randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO "Review"
       ("id","kind","cafId","cafHandle","authorUserId","authorAnonId","authorName",
        "rating","body","status","chatId","dedupeKey","flagReason")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING',$10,$11,$12)`,
    id, row.kind, row.cafId || null, row.cafHandle || null,
    row.authorUserId || null, row.authorAnonId || null, row.authorName,
    row.rating, row.body, row.chatId || null, row.dedupeKey, row.flagReason || null);
  return { duplicate: false, status: 'PENDING', id };
}

export async function moderateReview(id, status, moderatedBy, note = null) {
  await ensureReviewTable();
  const rows = await db.$queryRawUnsafe(
    'SELECT * FROM "Review" WHERE "id" = $1 LIMIT 1', String(id || ''));
  if (!rows[0]) return null;
  await db.$executeRawUnsafe(
    `UPDATE "Review" SET "status" = $1, "moderatedBy" = $2,
       "moderatedAt" = CURRENT_TIMESTAMP, "adminNote" = $3,
       "updatedAt" = CURRENT_TIMESTAMP
     WHERE "id" = $4`,
    status, moderatedBy, note, rows[0].id);
  return { ...rows[0], status };
}
