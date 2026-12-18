// One-time Batch 4 schema apply (Dec 18 2026): notifications/unread +
// surprise check-ins & jokes. Idempotent DDL matching prisma/schema.prisma
// exactly. Runs once on the API service via a temporary start command:
//   node prisma/apply-batch4-schema.mjs && npm start
// then the start command is reverted to plain `npm start`.
// (Shared emus-db is only reachable from inside Render — never a new DB.)
//
// Backfill choices:
// - User.checkinsOptIn defaults TRUE (surprise check-ins ON, clear opt-out).
// - ThreadRead is backfilled for every existing DM pair with
//   lastReadAt = that pair's latest message time, so pre-Batch-4 history
//   does not light up unread badges; only new messages count.
import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';

const db = new PrismaClient();
const stmts = [
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "checkinsOptIn" BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'TEXT'`,
  `ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "checkinId" TEXT`,

  `CREATE TABLE IF NOT EXISTS "ThreadRead" (
     "id" TEXT NOT NULL,
     "userId" TEXT NOT NULL,
     "otherId" TEXT NOT NULL,
     "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "ThreadRead_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ThreadRead_userId_otherId_key" ON "ThreadRead"("userId", "otherId")`,
  `CREATE INDEX IF NOT EXISTS "ThreadRead_userId_idx" ON "ThreadRead"("userId")`,

  `CREATE TABLE IF NOT EXISTS "Notification" (
     "id" TEXT NOT NULL,
     "userId" TEXT NOT NULL,
     "type" TEXT NOT NULL,
     "title" TEXT NOT NULL,
     "body" TEXT NOT NULL DEFAULT '',
     "actorHandle" TEXT,
     "link" TEXT,
     "readAt" TIMESTAMP(3),
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "Notification_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt")`,
  `CREATE INDEX IF NOT EXISTS "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt")`,

  `CREATE TABLE IF NOT EXISTS "Checkin" (
     "id" TEXT NOT NULL,
     "cafId" TEXT NOT NULL,
     "kind" TEXT NOT NULL DEFAULT 'CHECKIN',
     "body" TEXT NOT NULL,
     "templateId" TEXT,
     "audience" TEXT NOT NULL DEFAULT 'ALL',
     "recipientIds" TEXT NOT NULL DEFAULT '',
     "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
     "scheduledFor" TIMESTAMP(3),
     "timezone" TEXT,
     "sentAt" TIMESTAMP(3),
     "deliveredCount" INTEGER NOT NULL DEFAULT 0,
     "skippedCount" INTEGER NOT NULL DEFAULT 0,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "Checkin_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "Checkin_status_scheduledFor_idx" ON "Checkin"("status", "scheduledFor")`,
  `CREATE INDEX IF NOT EXISTS "Checkin_cafId_createdAt_idx" ON "Checkin"("cafId", "createdAt")`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

// Foreign keys (added once; ignore "already exists" on re-run).
const fks = [
  `ALTER TABLE "ThreadRead" ADD CONSTRAINT "ThreadRead_userId_fkey"
     FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  `ALTER TABLE "ThreadRead" ADD CONSTRAINT "ThreadRead_otherId_fkey"
     FOREIGN KEY ("otherId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  `ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey"
     FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  `ALTER TABLE "Checkin" ADD CONSTRAINT "Checkin_cafId_fkey"
     FOREIGN KEY ("cafId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
];
for (const sql of fks) {
  try { await db.$executeRawUnsafe(sql); }
  catch (e) { if (!/already exists/i.test(String(e.message))) throw e; }
}

// Backfill ThreadRead for existing DM pairs (both directions), read up to
// each pair's latest message. cuid-shaped ids are not required by Postgres;
// a random hex id is fine for backfilled rows.
const pairs = await db.$queryRawUnsafe(
  `SELECT "senderId" AS a, "receiverId" AS b, max("createdAt") AS last_at
     FROM "Message" GROUP BY "senderId", "receiverId"`);
let backfilled = 0;
for (const p of pairs) {
  for (const [userId, otherId] of [[p.a, p.b], [p.b, p.a]]) {
    const id = 'b4' + crypto.randomBytes(11).toString('hex');
    const n = await db.$executeRawUnsafe(
      `INSERT INTO "ThreadRead" ("id","userId","otherId","lastReadAt","updatedAt")
       VALUES ($1,$2,$3,$4,$4) ON CONFLICT ("userId","otherId") DO NOTHING`,
      id, userId, otherId, p.last_at);
    backfilled += Number(n) || 0;
  }
}

const count = async (sql) => Number((await db.$queryRawUnsafe(sql))[0].n);
const stats = {
  users: await count(`SELECT count(*) AS n FROM "User"`),
  checkinsOptedIn: await count(`SELECT count(*) AS n FROM "User" WHERE "checkinsOptIn" = true`),
  threadReads: await count(`SELECT count(*) AS n FROM "ThreadRead"`),
  backfilled,
  notifications: await count(`SELECT count(*) AS n FROM "Notification"`),
  checkins: await count(`SELECT count(*) AS n FROM "Checkin"`),
};
console.log('[batch4-schema] applied:', JSON.stringify(stats));
await db.$disconnect();
