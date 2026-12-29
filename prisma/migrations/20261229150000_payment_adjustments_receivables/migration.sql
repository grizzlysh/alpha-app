-- CreateEnum
CREATE TYPE "PaymentAdjustmentReason" AS ENUM ('ROUNDING', 'DISCOUNT');

-- AlterTable
ALTER TABLE "trx_invoices" ADD COLUMN     "adjustment_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "trx_invoice_payments" ADD COLUMN     "adjustment_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "trx_invoice_payment_history" ADD COLUMN     "adjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "adjustment_reason" "PaymentAdjustmentReason";

-- AlterTable
ALTER TABLE "trx_sales" ADD COLUMN     "adjustment_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "trx_sale_payments" ADD COLUMN     "adjustment_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "trx_sale_payment_history" ADD COLUMN     "adjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "adjustment_reason" "PaymentAdjustmentReason";

-- AlterTable
ALTER TABLE "trx_cash_entries" ADD COLUMN     "receivable_payment_id" INTEGER;

-- CreateTable
CREATE TABLE "trx_receivables" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "pharmacy_id" INTEGER NOT NULL,
    "customer_id" INTEGER NOT NULL,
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

    CONSTRAINT "trx_receivables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trx_receivable_payments" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "receivable_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "adjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "adjustment_reason" "PaymentAdjustmentReason",
    "payment_method" "PaymentMethod" NOT NULL,
    "payment_date" TIMESTAMP(3) NOT NULL,
    "description" TEXT,
    "shift_id" INTEGER,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trx_receivable_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trx_receivables_uuid_key" ON "trx_receivables"("uuid");

-- CreateIndex
CREATE INDEX "trx_receivables_pharmacy_id_payment_status_idx" ON "trx_receivables"("pharmacy_id", "payment_status");

-- CreateIndex
CREATE INDEX "trx_receivables_customer_id_idx" ON "trx_receivables"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "trx_receivable_payments_uuid_key" ON "trx_receivable_payments"("uuid");

-- CreateIndex
CREATE INDEX "trx_receivable_payments_receivable_id_idx" ON "trx_receivable_payments"("receivable_id");

-- CreateIndex
CREATE INDEX "trx_receivable_payments_shift_id_idx" ON "trx_receivable_payments"("shift_id");

-- CreateIndex
CREATE UNIQUE INDEX "trx_cash_entries_receivable_payment_id_key" ON "trx_cash_entries"("receivable_payment_id");

-- AddForeignKey
ALTER TABLE "trx_cash_entries" ADD CONSTRAINT "trx_cash_entries_receivable_payment_id_fkey" FOREIGN KEY ("receivable_payment_id") REFERENCES "trx_receivable_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_receivables" ADD CONSTRAINT "trx_receivables_pharmacy_id_fkey" FOREIGN KEY ("pharmacy_id") REFERENCES "mst_pharmacies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_receivables" ADD CONSTRAINT "trx_receivables_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "mst_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_receivables" ADD CONSTRAINT "trx_receivables_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_receivable_payments" ADD CONSTRAINT "trx_receivable_payments_receivable_id_fkey" FOREIGN KEY ("receivable_id") REFERENCES "trx_receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_receivable_payments" ADD CONSTRAINT "trx_receivable_payments_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "trx_cashier_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trx_receivable_payments" ADD CONSTRAINT "trx_receivable_payments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "mst_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- How money is shown, and how far a payment may miss the bill. Existing pharmacies keep the Indonesian format.
INSERT INTO mst_business_parameters (uuid, pharmacy_id, key, value, data_type, description, created_at, updated_at)
SELECT gen_random_uuid()::text, p.id, d.key, d.value, d.type::"DataType", d.description, NOW(), NOW()
FROM mst_pharmacies p
CROSS JOIN (VALUES
  ('CURRENCY_THOUSAND_SEPARATOR', 'DOT', 'STRING', 'Thousand separator of money amounts: DOT or COMMA (the decimal separator becomes the other one)'),
  ('CURRENCY_DECIMAL_SEPARATOR', 'COMMA', 'STRING', 'Decimal separator of money amounts: COMMA or DOT (the thousand separator becomes the other one)'),
  ('CURRENCY_DECIMAL_DIGITS', '0', 'NUMBER', 'Digits shown after the decimal separator of money amounts: 0, 1 or 2'),
  ('PAYMENT_ROUNDING_LIMIT', '10000', 'NUMBER', 'Largest payment rounding (Rp): the most that can be paid above a bill, and the most a cashier can leave unpaid on a patient debt')
) AS d(key, value, type, description)
ON CONFLICT (pharmacy_id, key) DO NOTHING;
