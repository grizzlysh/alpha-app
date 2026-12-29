-- Debts that are not supplier invoices. Only adds; existing data is not touched.
-- AlterEnum

ALTER TYPE "CashEntrySource" ADD VALUE 'LOAN';
ALTER TYPE "CashEntrySource" ADD VALUE 'LOAN_PAYMENT';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'OVERDUE_DEBTS';

-- AlterTable
ALTER TABLE "trx_cash_entries" ADD COLUMN     "payable_id" INTEGER,
ADD COLUMN     "payable_payment_id" INTEGER;

-- CreateTable
CREATE TABLE "trx_payables" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "pharmacy_id" INTEGER NOT NULL,
    "lender" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "paid_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "adjustment_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "debt_date" TIMESTAMP(3) NOT NULL,
    "due_date" TIMESTAMP(3),
    "description" TEXT,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "trx_payables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trx_payable_payments" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "payable_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "adjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "adjustment_reason" "PaymentAdjustmentReason",
    "payment_method" "PaymentMethod" NOT NULL,
    "payment_date" TIMESTAMP(3) NOT NULL,
    "description" TEXT,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trx_payable_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trx_payables_uuid_key" ON "trx_payables"("uuid");

-- CreateIndex
CREATE INDEX "trx_payables_pharmacy_id_payment_status_idx" ON "trx_payables"("pharmacy_id", "payment_status");

-- CreateIndex
CREATE UNIQUE INDEX "trx_payable_payments_uuid_key" ON "trx_payable_payments"("uuid");

-- CreateIndex
CREATE INDEX "trx_payable_payments_payable_id_idx" ON "trx_payable_payments"("payable_id");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_payable_payment_id_key" ON "trx_cash_entries"("payable_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_payable_id_key" ON "trx_cash_entries"("payable_id");

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_payable_payment_id_fkey" FOREIGN KEY ("payable_payment_id") REFERENCES "trx_payable_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_payable_id_fkey" FOREIGN KEY ("payable_id") REFERENCES "trx_payables"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_payables" ADD CONSTRAINT "trx_payables_pharmacy_id_fkey" FOREIGN KEY ("pharmacy_id") REFERENCES "mst_pharmacies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_payables" ADD CONSTRAINT "trx_payables_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_payable_payments" ADD CONSTRAINT "trx_payable_payments_payable_id_fkey" FOREIGN KEY ("payable_id") REFERENCES "trx_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_payable_payments" ADD CONSTRAINT "trx_payable_payments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

