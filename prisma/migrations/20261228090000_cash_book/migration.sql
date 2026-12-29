-- CreateEnum
CREATE TYPE "CashAccountKind" AS ENUM ('CASH', 'NON_CASH');

-- CreateEnum
CREATE TYPE "CashEntryType" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "CashEntrySource" AS ENUM ('SALE', 'DEBT_PAYMENT', 'REFUND', 'INVOICE', 'MANUAL', 'TRANSFER', 'SHIFT_DIFFERENCE', 'REPAYMENT');

-- CreateEnum
CREATE TYPE "CashEntryStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'REPAID', 'VOID');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'CASH_EXPENSE_DUE';
ALTER TYPE "NotificationType" ADD VALUE 'CASH_REVIEW_PENDING';

-- AlterTable
ALTER TABLE "trx_cashier_shifts" ADD COLUMN     "cash_account_id" INTEGER;

-- CreateTable
CREATE TABLE "mst_cash_accounts" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "pharmacy_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CashAccountKind" NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "opening_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "opening_at" TIMESTAMP(3),
    "count_from" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mst_cash_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mst_cash_categories" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "pharmacy_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "type" "CashEntryType" NOT NULL,
    "reminder_day" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mst_cash_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trx_cash_entries" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "pharmacy_id" INTEGER NOT NULL,
    "account_id" INTEGER NOT NULL,
    "type" "CashEntryType" NOT NULL,
    "source" "CashEntrySource" NOT NULL,
    "status" "CashEntryStatus" NOT NULL DEFAULT 'APPROVED',
    "amount" DECIMAL(14,2) NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "category_id" INTEGER,
    "shift_id" INTEGER,
    "counted" BOOLEAN NOT NULL DEFAULT true,
    "sale_payment_history_id" INTEGER,
    "invoice_payment_history_id" INTEGER,
    "refunded_sale_id" INTEGER,
    "repayment_of_id" INTEGER,
    "transfer_uuid" TEXT,
    "reviewed_by_id" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "voided_by_id" INTEGER,
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trx_cash_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mst_cash_accounts_uuid_key" ON "mst_cash_accounts"("uuid");

-- CreateIndex
CREATE UNIQUE INDEX "mst_cash_accounts_pharmacy_id_name_key" ON "mst_cash_accounts"("pharmacy_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "mst_cash_categories_uuid_key" ON "mst_cash_categories"("uuid");

-- CreateIndex
CREATE UNIQUE INDEX "mst_cash_categories_pharmacy_id_type_name_key" ON "mst_cash_categories"("pharmacy_id", "type", "name");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_uuid_key" ON "trx_cash_entries"("uuid");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_sale_payment_history_id_key" ON "trx_cash_entries"("sale_payment_history_id");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_invoice_payment_history_id_key" ON "trx_cash_entries"("invoice_payment_history_id");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_repayment_of_id_key" ON "trx_cash_entries"("repayment_of_id");

-- CreateIndex
CREATE INDEX "trx_cash_entries_pharmacy_id_occurred_at_idx" ON "trx_cash_entries"("pharmacy_id", "occurred_at");

-- CreateIndex
CREATE INDEX "trx_cash_entries_account_id_occurred_at_idx" ON "trx_cash_entries"("account_id", "occurred_at");

-- CreateIndex
CREATE INDEX "trx_cash_entries_category_id_idx" ON "trx_cash_entries"("category_id");

-- CreateIndex
CREATE INDEX "trx_cash_entries_shift_id_idx" ON "trx_cash_entries"("shift_id");

-- CreateIndex
CREATE INDEX "trx_cash_entries_refunded_sale_id_idx" ON "trx_cash_entries"("refunded_sale_id");

-- AddForeignKey
ALTER TABLE "trx_cashier_shifts" ADD CONSTRAINT "trx_cashier_shifts_cash_account_id_fkey" FOREIGN KEY ("cash_account_id") REFERENCES "mst_cash_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mst_cash_accounts" ADD CONSTRAINT "mst_cash_accounts_pharmacy_id_fkey" FOREIGN KEY ("pharmacy_id") REFERENCES "mst_pharmacies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mst_cash_categories" ADD CONSTRAINT "mst_cash_categories_pharmacy_id_fkey" FOREIGN KEY ("pharmacy_id") REFERENCES "mst_pharmacies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_pharmacy_id_fkey" FOREIGN KEY ("pharmacy_id") REFERENCES "mst_pharmacies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "mst_cash_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "mst_cash_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "trx_cashier_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_sale_payment_history_id_fkey" FOREIGN KEY ("sale_payment_history_id") REFERENCES "trx_sale_payment_history"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_invoice_payment_history_id_fkey" FOREIGN KEY ("invoice_payment_history_id") REFERENCES "trx_invoice_payment_history"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_refunded_sale_id_fkey" FOREIGN KEY ("refunded_sale_id") REFERENCES "trx_sales"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_repayment_of_id_fkey" FOREIGN KEY ("repayment_of_id") REFERENCES "trx_cash_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One default account per kind per pharmacy.
CREATE UNIQUE INDEX "mst_cash_accounts_one_default_per_kind" ON "mst_cash_accounts"("pharmacy_id", "kind") WHERE "is_default";

-- ── Starting data for the pharmacies that already exist ──────────────────────
INSERT INTO "mst_cash_accounts" ("uuid", "pharmacy_id", "name", "kind", "is_default", "updated_at")
SELECT gen_random_uuid()::text, p."id", v.name, v.kind::"CashAccountKind", true, CURRENT_TIMESTAMP
FROM "mst_pharmacies" p
CROSS JOIN (VALUES ('Brankas', 'CASH'), ('Bank', 'NON_CASH')) AS v(name, kind);

INSERT INTO "mst_cash_categories" ("uuid", "pharmacy_id", "name", "type", "updated_at")
SELECT gen_random_uuid()::text, p."id", v.name, v.type::"CashEntryType", CURRENT_TIMESTAMP
FROM "mst_pharmacies" p
CROSS JOIN (VALUES
  ('Modal', 'IN'), ('Investasi', 'IN'), ('Hibah', 'IN'), ('Lain-lain', 'IN'),
  ('Listrik', 'OUT'), ('Air', 'OUT'), ('Telepon & Internet', 'OUT'), ('Gaji', 'OUT'), ('Sewa', 'OUT'), ('Lain-lain', 'OUT')
) AS v(name, type);

-- Shifts open right now belong to the cash account.
UPDATE "trx_cashier_shifts" s SET "cash_account_id" = a."id"
FROM "mst_cash_accounts" a
WHERE a."pharmacy_id" = s."pharmacy_id" AND a."kind" = 'CASH' AND a."is_default" AND s."status" = 'OPEN';

-- ── Permissions ──────────────────────────────────────────────────────────────
-- Grants follow the role type. A permission that already exists keeps the
-- grants it has. shifts.* and audit_logs.read came with earlier versions but
-- were only ever added by the seed, so they are filled in here when missing.
WITH added AS (
  INSERT INTO "mst_permissions" ("uuid", "module", "action", "description", "updated_at")
  VALUES
    (gen_random_uuid()::text, 'cash',       'read',   'View the cash book, balances and assets', CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'cash',       'manage', 'Record and review cash entries, transfers, accounts and categories', CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'expenses',   'create', 'Record an expense (reviewed by a manager)', CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'shifts',     'read',   'View cashier shifts', CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'shifts',     'manage', 'View and close every cashier''s shift', CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'audit_logs', 'read',   'View the activity log', CURRENT_TIMESTAMP)
  ON CONFLICT ("module", "action") DO NOTHING
  RETURNING "id", "module", "action"
)
INSERT INTO "mst_role_permissions" ("uuid", "role_id", "permission_id", "is_enabled", "updated_at")
SELECT gen_random_uuid()::text, r."id", a."id", true, CURRENT_TIMESTAMP
FROM "mst_roles" r
CROSS JOIN added a
WHERE r."deleted_at" IS NULL
  AND r."pharmacy_id" IS NULL
  AND CASE a."module" || '.' || a."action"
    WHEN 'expenses.create' THEN r."type"::text IN ('OWNER', 'ADMIN', 'HEAD_PHARMACIST', 'PHARMACIST', 'CASHIER')
    WHEN 'shifts.read'     THEN r."type"::text IN ('OWNER', 'ADMIN', 'HEAD_PHARMACIST', 'PHARMACIST', 'CASHIER')
    WHEN 'audit_logs.read' THEN r."type"::text IN ('OWNER', 'HEAD_PHARMACIST')
    ELSE r."type"::text IN ('OWNER', 'ADMIN', 'HEAD_PHARMACIST')
  END;
