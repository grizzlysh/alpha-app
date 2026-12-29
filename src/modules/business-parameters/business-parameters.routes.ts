import { Router } from 'express'
import * as BusinessParameterController from './business-parameters.controller'
import { authenticate } from '@middlewares/auth'
import { requirePharmacyAccess, requirePermission } from '@middlewares/roleGuard'
import { validateBody, validateQuery } from '@middlewares/validate'
import { PERMISSIONS } from '@constants/permissions'
import { businessParameterQuerySchema, updateBusinessParameterSchema } from './business-parameters.validation'

const router: Router = Router()
router.use(authenticate)
router.use(requirePharmacyAccess)
router.get('/', requirePermission(PERMISSIONS.BUSINESS_PARAMETERS_READ), validateQuery(businessParameterQuerySchema), BusinessParameterController.getBusinessParameters)
// What the till needs to show the same totals the server will charge. Cashiers
// sell without being able to read every parameter.
router.get('/pos', requirePermission(PERMISSIONS.SALES_CREATE), BusinessParameterController.getPosParameters)
router.get('/:business_parameter_uuid', requirePermission(PERMISSIONS.BUSINESS_PARAMETERS_READ), BusinessParameterController.getBusinessParameter)
router.put('/:business_parameter_uuid', requirePermission(PERMISSIONS.BUSINESS_PARAMETERS_UPDATE), validateBody(updateBusinessParameterSchema), BusinessParameterController.updateBusinessParameter)
export default router
