import { Router } from 'express'
import { PERMISSIONS } from '@constants/permissions'
import { authenticate } from '@middlewares/auth'
import { requireAnyPermission, requirePermission, requirePharmacyAccess } from '@middlewares/roleGuard'
import { validateBody, validateQuery } from '@middlewares/validate'
import * as PayableController from './payables.controller'
import { createPayableSchema, payablePaymentSchema, payableQuerySchema, updatePayableSchema } from './payables.validation'

// What the pharmacy owes is not for cashiers: seen by whoever sees the balances,
// changed by CASH_MANAGE only.
const router: Router = Router()
router.use(authenticate)
router.use(requirePharmacyAccess)
const reader = requireAnyPermission(PERMISSIONS.CASH_READ, PERMISSIONS.CASH_MANAGE)
const manager = requirePermission(PERMISSIONS.CASH_MANAGE)

router.get('/', reader, validateQuery(payableQuerySchema), PayableController.getPayables)
router.post('/', manager, validateBody(createPayableSchema), PayableController.createPayable)
router.get('/:uuid', reader, PayableController.getPayable)
router.put('/:uuid', manager, validateBody(updatePayableSchema), PayableController.updatePayable)
router.delete('/:uuid', manager, PayableController.deletePayable)
router.post('/:uuid/payments', manager, validateBody(payablePaymentSchema), PayableController.addPayment)
router.delete('/:uuid/payments/:payment_uuid', manager, PayableController.deletePayment)

export default router
