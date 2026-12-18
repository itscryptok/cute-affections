// One-time Batch 2 schema apply (Dec 18 2026): email verification +
// password reset. Idempotent DDL matching prisma/schema.prisma exactly
// (verified against `prisma migrate diff --from-empty --script`), plus
// grandfather backfill: every pre-existing account is marked verified.
//
// Why not `prisma db push` from a workstation? The shared emus-db is only
// reachable from inside Render (internal hostname), so this runs once on
// the API service via a temporary start command:
//   node prisma/apply-batch2-schema.mjs && npm start
// then the start command is reverted to plain `npm start`.
// DO NOT leave it in the start command: the backfill would auto-verify
// new signups on every restart.
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const stmts = [
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMP(3)`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS "AuthToken" (
     "id" TEXT NOT NULL,
     "userId" TEXT NOT NULL,
     "purpose" TEXT NOT NULL,
     "tokenHash" TEXT NOT NULL,
     "expiresAt" TIMESTAMP(3) NOT NULL,
     "usedAt" TIMESTAMP(3),
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "AuthToken_pkey" PRIMARY KEY ("id")
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "AuthToken_tokenHash_key" ON "AuthToken"("tokenHash")`,
  `CREATE INDEX IF NOT EXISTS "AuthToken_userId_purpose_idx" ON "AuthToken"("userId", "purpose")`,
  `DO $$ BEGIN
     ALTER TABLE "AuthToken" ADD CONSTRAINT "AuthToken_userId_fkey"
       FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
   EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

// Raw SQL for counts/backfill: the deployed Prisma client may predate the
// new fields (schema.prisma ships in the next commit), so typed queries
// against emailVerifiedAt/AuthToken would fail validation here.
const count = async (sql) => Number((await db.$queryRawUnsafe(sql))[0].n);
const total = await count(`SELECT count(*) AS n FROM "User"`);
const unverifiedBefore = await count(`SELECT count(*) AS n FROM "User" WHERE "emailVerifiedAt" IS NULL`);
const backfilled = await db.$executeRawUnsafe(
  `UPDATE "User" SET "emailVerifiedAt" = CURRENT_TIMESTAMP WHERE "emailVerifiedAt" IS NULL`);
const unverifiedAfter = await count(`SELECT count(*) AS n FROM "User" WHERE "emailVerifiedAt" IS NULL`);
const tokens = await count(`SELECT count(*) AS n FROM "AuthToken"`);
console.log('[batch2-schema] applied:', JSON.stringify({
  totalUsers: total, unverifiedBefore, backfilled, unverifiedAfter, authTokenRows: tokens,
}));
await db.$disconnect();
