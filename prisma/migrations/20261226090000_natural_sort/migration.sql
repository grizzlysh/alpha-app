-- Natural sort for names, codes and batch numbers: "Etalase 2" before
-- "Etalase 10", "Amlodipin 5 mg" before "Amlodipin 10 mg", and upper/lower
-- case side by side ("apotek alfa", "Apotek Sejahtera").
--
-- Only how values are ordered changes: no data is rewritten, and equality
-- stays exact (case-sensitive), so unique names and lookups behave as before.
-- A PostgreSQL built without ICU skips this with a notice and keeps the old order.
DO $$
DECLARE
  target RECORD;
  col_type TEXT;
BEGIN
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_collation WHERE collname = 'natural') THEN
      CREATE COLLATION "natural" (provider = icu, locale = 'und-u-kn-true');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'natural sort skipped: ICU collations are not available (%)', SQLERRM;
    RETURN;
  END;

  FOR target IN
    SELECT * FROM (VALUES
      ('mst_roles', 'name'),
      ('mst_pharmacies', 'name'),
      ('mst_pharmacies', 'code'),
      ('mst_users', 'name'),
      ('mst_storage_cabinets', 'name'),
      ('mst_storage_cabinets', 'code'),
      ('mst_storage_shelves', 'name'),
      ('mst_storage_shelves', 'code'),
      ('mst_storage_bins', 'name'),
      ('mst_storage_bins', 'code'),
      ('mst_medicine_shapes', 'name'),
      ('mst_medicine_types', 'name'),
      ('mst_medicine_classes', 'name'),
      ('mst_medicines', 'name'),
      ('mst_medicines', 'base_name'),
      ('mst_medicine_ingredients', 'name'),
      ('mst_distributors', 'name'),
      ('mst_customers', 'name'),
      ('mst_doctors', 'name'),
      ('trx_invoice_details', 'batch_number'),
      ('inv_stock_details', 'batch_number')
    ) AS t(tbl, col)
  LOOP
    -- Keep each column's own type (text or varchar(n)); only the collation changes.
    SELECT format_type(a.atttypid, a.atttypmod) INTO col_type
    FROM pg_attribute a
    WHERE a.attrelid = format('%I', target.tbl)::regclass AND a.attname = target.col AND NOT a.attisdropped;

    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE %s COLLATE "natural"', target.tbl, target.col, col_type);
  END LOOP;
END $$;
