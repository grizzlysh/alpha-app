import { Request, Response, NextFunction } from 'express'
import { PatientCareMode } from '@constants/defaultCatalog'
import { UnauthorizedException } from '@exceptions/UnauthorizedException'
import { assertPatientCare } from '@utils/patientCare'

/**
 * Blocks a route unless the selected pharmacy offers at least `minimum` patient
 * services (PATIENT_CARE_MODE). Applies to everyone: a service that is off is off.
 * Mount after authenticate + requirePharmacyAccess.
 */
export const requirePatientCare = (minimum: PatientCareMode) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.pharmacyId) throw new UnauthorizedException()
      await assertPatientCare(req.user.pharmacyId, minimum)
      next()
    } catch (err) {
      next(err)
    }
  }
}
