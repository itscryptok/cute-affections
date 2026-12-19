// Dec 19 2026 schema apply: CAF-only tip/subscribe icons, tip priority
// credits, payment recipient ledger. Idempotent DDL matching
// prisma/schema.prisma; backfills ledger rows for existing tips/subs.
// Runs once on API via temporary start command, then reverted to npm start.
// Shared emus-db schema cute_affections — never a new DB.
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient();
const stmts = [
  `ALTER TABLE "Participant" ADD COLUMN IF NOT EXISTS "priorityBypassUntil" TIMESTAMP(3)`,
  `ALTER TABLE "Tip" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT`,
  `ALTER TABLE "Tip" ADD COLUMN IF NOT EXISTS "currency" TEXT NOT NULL DEFAULT 'USD'`,
  `ALTER TABLE "Tip" ADD COLUMN IF NOT EXISTS "chatId" TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Tip_idempotencyKey_key" ON "Tip"("idempotencyKey")`,
  `CREATE TABLE IF NOT EXISTS "PaymentLedger" (
    "id" TEXT NOT NULL, "type" TEXT NOT NULL, "sourceId" TEXT,
    "payerUserId" TEXT, "payerHandle" TEXT, "payerLabel" TEXT NOT NULL DEFAULT '',
    "recipientUserId" TEXT NOT NULL, "recipientHandle" TEXT NOT NULL,
    "recipientSubaccountId" TEXT, "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD', "platformCutCents" INTEGER NOT NULL,
    "netCents" INTEGER NOT NULL, "status" TEXT NOT NULL DEFAULT 'PAID',
    "mock" BOOLEAN NOT NULL DEFAULT true, "whopRef" TEXT,
    "subscriptionId" TEXT, "chatId" TEXT, "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentLedger_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PaymentLedger_idempotencyKey_key" ON "PaymentLedger"("idempotencyKey")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PaymentLedger_type_sourceId_key" ON "PaymentLedger"("type", "sourceId")`,
  `CREATE INDEX IF NOT EXISTS "PaymentLedger_recipientUserId_createdAt_idx" ON "PaymentLedger"("recipientUserId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "PaymentLedger_payerUserId_createdAt_idx" ON "PaymentLedger"("payerUserId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "PaymentLedger_createdAt_idx" ON "PaymentLedger"("createdAt")`,
  `CREATE TABLE IF NOT EXISTS "PriorityCredit" (
    "id" TEXT NOT NULL, "payerUserId" TEXT NOT NULL, "cafUserId" TEXT NOT NULL,
    "cafHandle" TEXT NOT NULL, "sourceType" TEXT NOT NULL DEFAULT 'TIP',
    "sourceId" TEXT, "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3), "consumedChatId" TEXT,
    CONSTRAINT "PriorityCredit_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "PriorityCredit_payerUserId_status_createdAt_idx" ON "PriorityCredit"("payerUserId", "status", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "PriorityCredit_cafUserId_status_idx" ON "PriorityCredit"("cafUserId", "status")`,
];
for (const sql of stmts) await db.$executeRawUnsafe(sql);

// Backfill ledger from existing tips + subscriptions (idempotent via
// unique type+sourceId). Payer handle resolved from User when registered.
const tips = await db.tip.findMany({ orderBy: { createdAt: 'asc' } }).catch(() => []);
let backfilled = 0;
for (const t of tips) {
  const payer = t.payerUserId ? await db.user.findUnique({ where: { id: t.payerUserId } }).catch(() => null) : null;
  const r = await db.paymentLedger.createMany({
    data: [{ type: 'TIP', sourceId: t.id, payerUserId: t.payerUserId, payerHandle: payer?.handle || null,
      payerLabel: t.payerLabel, recipientUserId: t.recipientUserId, recipientHandle: t.recipientHandle,
      recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
      platformCutCents: t.platformCutCents, netCents: t.netCents, status: t.status,
      whopRef: t.whopTipId, createdAt: t.createdAt }],
    skipDuplicates: true,
  }).catch(() => ({ count: 0 }));
  backfilled += r.count;
}
const subs = await db.subscription.findMany({ include: { client: true, caf: true } }).catch(() => []);
for (const s of subs) {
  const r = await db.paymentLedger.createMany({
    data: [{ type: 'SUBSCRIPTION', sourceId: s.id, subscriptionId: s.id,
      payerUserId: s.clientId, payerHandle: s.client?.handle || null, payerLabel: s.client?.displayName || '',
      recipientUserId: s.cafId, recipientHandle: s.caf?.handle || '',
      recipientSubaccountId: s.caf?.whopSubaccountId || null, amountCents: s.priceCents,
      platformCutCents: s.platformCutCents, netCents: s.priceCents - s.platformCutCents,
      status: s.status, whopRef: s.whopSubscriptionId, createdAt: s.createdAt }],
    skipDuplicates: true,
  }).catch(() => ({ count: 0 }));
  backfilled += r.count;
}
const [ledgerCount, creditCount] = await Promise.all([
  db.paymentLedger.count().catch(() => -1),
  db.priorityCredit.count().catch(() => -1),
]);
console.log('[dec19-schema] ledger rows:', ledgerCount, 'backfilled:', backfilled, 'priority credits:', creditCount);
if (ledgerCount < 0 || creditCount < 0) process.exitCode = 1;
await db.$disconnect();
