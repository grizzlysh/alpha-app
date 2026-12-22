-- Optional health-check results on a visit (pharmacy health check or doctor's exam).
ALTER TABLE "trx_medical_visits" ADD COLUMN "blood_glucose" INTEGER;
ALTER TABLE "trx_medical_visits" ADD COLUMN "cholesterol" INTEGER;
ALTER TABLE "trx_medical_visits" ADD COLUMN "uric_acid" DECIMAL(4,1);

-- Which patient services a pharmacy offers. Existing pharmacies keep everything (CLINIC).
INSERT INTO mst_business_parameters (uuid, pharmacy_id, key, value, data_type, description, created_at, updated_at)
SELECT gen_random_uuid()::text, p.id, 'PATIENT_CARE_MODE', 'CLINIC', 'STRING'::"DataType",
       'Patient services for an APOTEK: PHARMACY_ONLY, HEALTH_CHECK or CLINIC (clinics, hospitals and puskesmas always use CLINIC)', NOW(), NOW()
FROM mst_pharmacies p
ON CONFLICT (pharmacy_id, key) DO NOTHING;
