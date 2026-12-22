import { beforeAll, describe, expect, it } from 'vitest'
import { PharmacyFixture, as, createPharmacy, roleUuid, selectPharmacy, uid } from './helpers'

const KEY = 'PATIENT_CARE_MODE'

async function setMode(f: PharmacyFixture, value: string): Promise<number> {
  const param = (await as(f.owner).get(`/api/business-parameters?search=${KEY}`)).body.data.find((p: { key: string }) => p.key === KEY)
  return (await as(f.owner).put(`/api/business-parameters/${param.uuid}`, { value })).status
}

async function newPatient(f: PharmacyFixture): Promise<string> {
  const res = await as(f.owner).post('/api/customers', { customerType: 'PATIENT', name: `Pasien ${uid()}` })
  expect(res.status).toBe(201)
  return res.body.data.uuid
}

const visit = (extra: Record<string, unknown> = {}) => ({ visitDate: new Date().toISOString(), ...extra })

describe('patient care mode', () => {
  let f: PharmacyFixture
  let patient: string

  beforeAll(async () => {
    f = await createPharmacy({ patientCareMode: 'PHARMACY_ONLY' })
    patient = await newPatient(f)
  })

  it('starts with the mode chosen when the pharmacy was created, and tells the client', async () => {
    const res = await selectPharmacy(f.owner, f.pharmacyUuid)
    expect(res.body.data.currentPharmacy.patientCareMode).toBe('PHARMACY_ONLY')
  })

  it('PHARMACY_ONLY: keeps allergies, blocks visits, examinations and doctor roles', async () => {
    const allergy = await as(f.owner).post(`/api/medical-records/${patient}/allergies`, {
      allergenName: 'Amoxicillin',
      allergenType: 'MEDICINE',
      severity: 'SEVERE',
    })
    expect(allergy.status).toBe(201)

    expect((await as(f.owner).get(`/api/medical-records/${patient}/visits`)).status).toBe(403)
    expect((await as(f.owner).post(`/api/medical-records/${patient}/visits`, visit({ bloodPressure: '120/80' }))).status).toBe(403)
    expect((await as(f.owner).get('/api/examinations')).status).toBe(403)

    const doctor = await as(f.adminToken).post('/api/users', {
      name: `Dokter ${uid()}`,
      email: `doctor.${uid().toLowerCase()}@test.local`,
      placement: {
        pharmacyUuid: f.pharmacyUuid,
        roleUuid: await roleUuid(f.adminToken, 'DOCTOR'),
        joinedAt: new Date().toISOString(),
        license: { licenseNumber: `SIP-${uid()}`, validFrom: new Date('2025-01-01').toISOString(), validUntil: new Date('2030-01-01').toISOString() },
      },
    })
    expect(doctor.status).toBe(400)
    expect(doctor.body.code).toBe('ROLE_NEEDS_CLINIC')
  })

  it('HEALTH_CHECK: records vital signs and lab results, but no doctor fields', async () => {
    expect(await setMode(f, 'HEALTH_CHECK')).toBe(200)

    const check = await as(f.owner).post(
      `/api/medical-records/${patient}/visits`,
      visit({ bloodPressure: '130/85', bloodGlucose: 145, cholesterol: 210, uricAcid: 6.8, notes: 'Puasa 8 jam' })
    )
    expect(check.status).toBe(201)
    expect(check.body.data.bloodGlucose).toBe(145)
    expect(check.body.data.cholesterol).toBe(210)
    expect(Number(check.body.data.uricAcid)).toBe(6.8)

    const withDiagnosis = await as(f.owner).post(`/api/medical-records/${patient}/visits`, visit({ diagnosis: 'Hipertensi' }))
    expect(withDiagnosis.status).toBe(400)
    expect(withDiagnosis.body.code).toBe('VISIT_DOCTOR_FIELDS_NEED_CLINIC')

    expect((await as(f.owner).get('/api/examinations')).status).toBe(403)
  })

  it('CLINIC: everything, lab results optional in the exam too', async () => {
    expect(await setMode(f, 'CLINIC')).toBe(200)
    expect((await as(f.owner).get('/api/examinations')).status).toBe(200)

    const doctorVisit = await as(f.owner).post(`/api/medical-records/${patient}/visits`, visit({ diagnosis: 'Hipertensi' }))
    expect(doctorVisit.status).toBe(201)
    expect(doctorVisit.body.data.bloodGlucose).toBeNull()
  })

  it('rejects an unknown mode', async () => {
    const status = await setMode(f, 'HOSPITAL')
    expect(status).toBe(400)
  })
})

describe('patient care mode outside an apotek', () => {
  it('a clinic always offers everything and cannot turn services off', async () => {
    const clinic = await createPharmacy({ category: 'KLINIK', patientCareMode: 'PHARMACY_ONLY' })
    const res = await selectPharmacy(clinic.owner, clinic.pharmacyUuid)
    expect(res.body.data.currentPharmacy.patientCareMode).toBe('CLINIC')
    expect((await as(clinic.owner).get('/api/examinations')).status).toBe(200)

    const param = (await as(clinic.owner).get(`/api/business-parameters?search=${KEY}`)).body.data.find((p: { key: string }) => p.key === KEY)
    const update = await as(clinic.owner).put(`/api/business-parameters/${param.uuid}`, { value: 'PHARMACY_ONLY' })
    expect(update.status).toBe(400)
    expect(update.body.code).toBe('PATIENT_CARE_MODE_LOCKED')
  })
})
