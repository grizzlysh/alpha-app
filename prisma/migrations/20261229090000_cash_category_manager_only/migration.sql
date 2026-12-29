-- Categories only managers may use (staff can record other income since this version).
ALTER TABLE "mst_cash_categories" ADD COLUMN "manager_only" BOOLEAN NOT NULL DEFAULT false;

UPDATE "mst_cash_categories" SET "manager_only" = true WHERE "type" = 'IN' AND "name" IN ('Modal', 'Investasi');
