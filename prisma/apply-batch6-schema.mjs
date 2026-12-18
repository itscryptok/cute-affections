// One-time Batch 6 schema apply (Dec 18 2026): account deletion tombstone
// timestamp + reserved handles. Idempotent DDL matching prisma/schema.prisma
// exactly. Runs once on the API service via a temporary start command:
//   node prisma/apply-batch6-schema.mjs && npm start
// then the start command is reverted to plain `npm start`.
// (Shared emus-db, schema cute_affections — never a new DB.)
//
// No backfill: deletedAt starts null for every existing account (nobody is
// deleted by the migration), ReservedHandle starts empty.
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const stmts = [
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3)`,
  `CREATE TABLE IF NOT EXISTS "ReservedHandle" (
     "id" TEXT NOT NULL,
     "handle" TEXT NOT NULL,
     "reason" TEXT NOT NULL DEFAULT 'account-deleted',
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "ReservedHandle_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ReservedHandle_handle_key" ON "ReservedHandle"("handle")`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

const count = async (sql) => Number((await db.$queryRawUnsafe(sql))[0].n);
const stats = {
  users: await count(`SELECT count(*) AS n FROM "User"`),
  usersDeleted: await count(`SELECT count(*) AS n FROM "User" WHERE "status" = 'DELETED'`),
  reservedHandles: await count(`SELECT count(*) AS n FROM "ReservedHandle"`),
};
console.log('[batch6-schema] applied:', JSON.stringify(stats));
await db.$disconnect();
