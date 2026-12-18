// One-time Batch 5 schema apply (Dec 18 2026): moderation queue + audit log
// + DB-backed rate-limit events + session denylist. Idempotent DDL matching
// prisma/schema.prisma exactly. Runs once on the API service via a temporary
// start command:
//   node prisma/apply-batch5-schema.mjs && npm start
// then the start command is reverted to plain `npm start`.
// (Shared emus-db is only reachable from inside Render — never a new DB.)
//
// Backfill choices:
// - Existing Report/RandomReport rows become OPEN (they were never triaged),
//   so the new queue shows the real backlog; admin can dismiss in bulk by
//   resolving/dismissing each, or leave them open.
// - Existing posts become moderationStatus VISIBLE (nothing hidden by the
//   migration itself).
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const stmts = [
  `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "moderationStatus" TEXT NOT NULL DEFAULT 'VISIBLE'`,
  `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "moderatedAt" TIMESTAMP(3)`,
  `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "moderatedBy" TEXT`,
  `CREATE INDEX IF NOT EXISTS "Post_moderationStatus_createdAt_idx" ON "Post"("moderationStatus", "createdAt")`,

  `ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'OPEN'`,
  `ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "adminNote" TEXT`,
  `ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "resolvedBy" TEXT`,
  `ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "resolvedAt" TIMESTAMP(3)`,
  `CREATE INDEX IF NOT EXISTS "Report_status_createdAt_idx" ON "Report"("status", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Report_reportedId_idx" ON "Report"("reportedId")`,

  `ALTER TABLE "RandomReport" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'OPEN'`,
  `ALTER TABLE "RandomReport" ADD COLUMN IF NOT EXISTS "adminNote" TEXT`,
  `ALTER TABLE "RandomReport" ADD COLUMN IF NOT EXISTS "resolvedBy" TEXT`,
  `ALTER TABLE "RandomReport" ADD COLUMN IF NOT EXISTS "resolvedAt" TIMESTAMP(3)`,
  `CREATE INDEX IF NOT EXISTS "RandomReport_status_createdAt_idx" ON "RandomReport"("status", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RandomReport_reportedParticipantId_idx" ON "RandomReport"("reportedParticipantId")`,

  `CREATE TABLE IF NOT EXISTS "AdminAuditLog" (
     "id" TEXT NOT NULL,
     "adminId" TEXT NOT NULL,
     "adminHandle" TEXT NOT NULL,
     "action" TEXT NOT NULL,
     "targetType" TEXT NOT NULL,
     "targetId" TEXT NOT NULL,
     "targetHandle" TEXT,
     "detail" TEXT NOT NULL DEFAULT '',
     "note" TEXT,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "AdminAuditLog_createdAt_idx" ON "AdminAuditLog"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "AdminAuditLog_targetType_targetId_idx" ON "AdminAuditLog"("targetType", "targetId")`,

  `CREATE TABLE IF NOT EXISTS "RateLimitEvent" (
     "id" TEXT NOT NULL,
     "bucket" TEXT NOT NULL,
     "key" TEXT NOT NULL,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "RateLimitEvent_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "RateLimitEvent_bucket_key_createdAt_idx" ON "RateLimitEvent"("bucket", "key", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RateLimitEvent_createdAt_idx" ON "RateLimitEvent"("createdAt")`,

  `CREATE TABLE IF NOT EXISTS "RevokedToken" (
     "id" TEXT NOT NULL,
     "tokenHash" TEXT NOT NULL,
     "userId" TEXT NOT NULL,
     "expiresAt" TIMESTAMP(3) NOT NULL,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "RevokedToken_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "RevokedToken_tokenHash_key" ON "RevokedToken"("tokenHash")`,
  `CREATE INDEX IF NOT EXISTS "RevokedToken_expiresAt_idx" ON "RevokedToken"("expiresAt")`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

const count = async (sql) => Number((await db.$queryRawUnsafe(sql))[0].n);
const stats = {
  posts: await count(`SELECT count(*) AS n FROM "Post"`),
  postsVisible: await count(`SELECT count(*) AS n FROM "Post" WHERE "moderationStatus" = 'VISIBLE'`),
  reportsOpen: await count(`SELECT count(*) AS n FROM "Report" WHERE "status" = 'OPEN'`),
  randomReportsOpen: await count(`SELECT count(*) AS n FROM "RandomReport" WHERE "status" = 'OPEN'`),
  auditLog: await count(`SELECT count(*) AS n FROM "AdminAuditLog"`),
  rateLimitEvents: await count(`SELECT count(*) AS n FROM "RateLimitEvent"`),
  revokedTokens: await count(`SELECT count(*) AS n FROM "RevokedToken"`),
};
console.log('[batch5-schema] applied:', JSON.stringify(stats));
await db.$disconnect();
