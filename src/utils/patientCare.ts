import { PharmacyCategory } from '@prisma/client'
import { prisma } from '@config/db'
import { PATIENT_CARE_MODES, PATIENT_CARE_MODE_KEY, PatientCareMode } from '@constants/defaultCatalog'
import { ForbiddenException } from '@exceptions/ForbiddenException'

const LEVEL: Record<PatientCareMode, number> = { PHARMACY_ONLY: 0, HEALTH_CHECK: 1, CLINIC: 2 }

export const isPatientCareMode = (value: unknown): value is PatientCareMode =>
  (PATIENT_CARE_MODES as readonly unknown[]).includes(value)

/** True when `mode` offers at least the services of `minimum`. */
export const patientCareAtLeast = (mode: PatientCareMode, minimum: PatientCareMode): boolean =>
  LEVEL[mode] >= LEVEL[minimum]

/**
 * The patient services a pharmacy offers. Only an APOTEK can turn services off;
 * a missing or unknown setting means everything (CLINIC), as before the setting existed.
 */
export const getPatientCareMode = async (pharmacyId: number): Promise<PatientCareMode> => {
  const pharmacy = await prisma.pharmacy.findUnique({
    where: { id: pharmacyId },
    select: {
      category: true,
      businessParameters: { where: { key: PATIENT_CARE_MODE_KEY }, select: { value: true } },
    },
  })
  if (!pharmacy || pharmacy.category !== PharmacyCategory.APOTEK) return 'CLINIC'
  const value = pharmacy.businessParameters[0]?.value
  return isPatientCareMode(value) ? value : 'CLINIC'
}

/** Throws 403 unless the pharmacy offers at least `minimum`; returns the pharmacy's mode. */
export const assertPatientCare = async (pharmacyId: number, minimum: PatientCareMode): Promise<PatientCareMode> => {
  const mode = await getPatientCareMode(pharmacyId)
  if (!patientCareAtLeast(mode, minimum)) throw new ForbiddenException('PATIENT_CARE_NOT_AVAILABLE')
  return mode
}
