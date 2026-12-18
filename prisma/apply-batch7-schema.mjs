// One-time Batch 7 index apply (Dec 18 2026): DB indexes for the
// message/report/participant lookups (plus directory, moderation-queue,
// unread, matching-queue and admin-latest scans) that had none — Postgres
// does not auto-index FK columns. Idempotent DDL matching the @@index
// declarations in prisma/schema.prisma exactly (Prisma default index
// naming), so a future `prisma db push` sees no drift. Runs once on the
// API service via a temporary start command:
//   node prisma/apply-batch7-schema.mjs && npm start
// then the start command is reverted to plain `npm start`.
// (Shared emus-db, schema cute_affections — never a new DB.)
//
// Plain CREATE INDEX (not CONCURRENTLY): tables are small, the brief lock
// is negligible, and IF NOT EXISTS keeps re-runs safe. No data is touched.
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const stmts = [
  `CREATE INDEX IF NOT EXISTS "User_role_status_createdAt_idx" ON "User"("role", "status", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ThreadRead_otherId_idx" ON "ThreadRead"("otherId")`,
  `CREATE INDEX IF NOT EXISTS "Post_authorId_createdAt_idx" ON "Post"("authorId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Post_flagged_createdAt_idx" ON "Post"("flagged", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Like_postId_idx" ON "Like"("postId")`,
  `CREATE INDEX IF NOT EXISTS "Follow_followingId_idx" ON "Follow"("followingId")`,
  `CREATE INDEX IF NOT EXISTS "Subscription_cafId_status_idx" ON "Subscription"("cafId", "status")`,
  `CREATE INDEX IF NOT EXISTS "Subscription_status_idx" ON "Subscription"("status")`,
  `CREATE INDEX IF NOT EXISTS "Message_senderId_createdAt_idx" ON "Message"("senderId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Message_receiverId_createdAt_idx" ON "Message"("receiverId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Message_flagged_createdAt_idx" ON "Message"("flagged", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Message_createdAt_idx" ON "Message"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "FilterAttempt_userId_createdAt_idx" ON "FilterAttempt"("userId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "FilterAttempt_participantId_createdAt_idx" ON "FilterAttempt"("participantId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "FilterAttempt_createdAt_idx" ON "FilterAttempt"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Report_reporterId_createdAt_idx" ON "Report"("reporterId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Block_blockedId_idx" ON "Block"("blockedId")`,
  `CREATE INDEX IF NOT EXISTS "AnonSession_status_lastSeenAt_idx" ON "AnonSession"("status", "lastSeenAt")`,
  `CREATE INDEX IF NOT EXISTS "AnonSession_createdAt_idx" ON "AnonSession"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Participant_state_wantsChat_queueSince_idx" ON "Participant"("state", "wantsChat", "queueSince")`,
  `CREATE INDEX IF NOT EXISTS "Participant_state_lastSeenAt_idx" ON "Participant"("state", "lastSeenAt")`,
  `CREATE INDEX IF NOT EXISTS "Participant_currentChatId_idx" ON "Participant"("currentChatId")`,
  `CREATE INDEX IF NOT EXISTS "ChatMember_participantId_idx" ON "ChatMember"("participantId")`,
  `CREATE INDEX IF NOT EXISTS "RandomMessage_chatId_createdAt_idx" ON "RandomMessage"("chatId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RandomMessage_senderId_createdAt_idx" ON "RandomMessage"("senderId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RandomMessage_flagged_createdAt_idx" ON "RandomMessage"("flagged", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RandomMessage_createdAt_idx" ON "RandomMessage"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Tip_recipientUserId_createdAt_idx" ON "Tip"("recipientUserId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Tip_payerUserId_createdAt_idx" ON "Tip"("payerUserId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "Tip_createdAt_idx" ON "Tip"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RandomReport_reporterParticipantId_createdAt_idx" ON "RandomReport"("reporterParticipantId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "RandomReport_chatId_idx" ON "RandomReport"("chatId")`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

// Verify from pg_indexes (current schema only) that every index exists.
const expected = stmts.map((s) => s.match(/"([A-Za-z0-9_]+_idx)"/)[1]);
const rows = await db.$queryRawUnsafe(
  `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`);
const present = new Set(rows.map((r) => r.indexname));
const missing = expected.filter((n) => !present.has(n));
console.log('[batch7-schema] indexes expected:', expected.length,
  'present:', expected.length - missing.length,
  'missing:', JSON.stringify(missing));
if (missing.length) process.exitCode = 1;
await db.$disconnect();
