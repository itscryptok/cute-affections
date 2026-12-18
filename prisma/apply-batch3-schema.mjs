// One-time Batch 3 schema apply (Dec 18 2026): profile editing + CAF
// onboarding (avatar, checklist timestamps, conduct attestation).
// Idempotent DDL matching prisma/schema.prisma exactly. No backfill:
// existing users start with no avatar and an incomplete checklist, which
// is the point — they review/save their profile once to complete it.
//
// Why not `prisma db push` from a workstation? The shared emus-db is only
// reachable from inside Render (internal hostname), so this runs once on
// the API service via a temporary start command:
//   node prisma/apply-batch3-schema.mjs && npm start
// then the start command is reverted to plain `npm start`.
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const stmts = [
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatarData" TEXT`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatarStatus" TEXT NOT NULL DEFAULT 'NONE'`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatarUpdatedAt" TIMESTAMP(3)`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "profileSetupAt" TIMESTAMP(3)`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "availabilitySetupAt" TIMESTAMP(3)`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "priceChoiceMadeAt" TIMESTAMP(3)`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "conductAttestedAt" TIMESTAMP(3)`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

// Raw SQL for counts: the deployed Prisma client may predate the new
// fields (schema.prisma ships in the next commit), so typed queries
// against them would fail validation here.
const count = async (sql) => Number((await db.$queryRawUnsafe(sql))[0].n);
const total = await count(`SELECT count(*) AS n FROM "User"`);
const withAvatar = await count(`SELECT count(*) AS n FROM "User" WHERE "avatarData" IS NOT NULL`);
const pendingReview = await count(`SELECT count(*) AS n FROM "User" WHERE "avatarStatus" = 'PENDING_REVIEW'`);
console.log('[batch3-schema] applied:', JSON.stringify({ totalUsers: total, withAvatar, pendingReview }));
await db.$disconnect();
