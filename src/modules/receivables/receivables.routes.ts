import { Router } from 'express'
import { PERMISSIONS } from '@constants/permissions'
import { authenticate } from '@middlewares/auth'
import { requireAnyPermission, requirePermission, requirePharmacyAccess } from '@middlewares/roleGuard'
import { validateBody, validateQuery } from '@middlewares/validate'
import * as ReceivableController from './receivables.controller'
import {
  createReceivableSchema,
  receivablePaymentSchema,
  receivableQuerySchema,
  updateReceivableSchema,
} from './receivables.validation'

// Everyone who handles cash sees what customers owe and records instalments;
// only CASH_MANAGE enters, changes or removes a debt from before the app.
const router: Router = Router()
router.use(authenticate)
router.use(requirePharmacyAccess)
const anyCash = requireAnyPermission(PERMISSIONS.EXPENSES_CREATE, PERMISSIONS.CASH_READ, PERMISSIONS.CASH_MANAGE)
const recorder = requireAnyPermission(PERMISSIONS.EXPENSES_CREATE, PERMISSIONS.CASH_MANAGE)
const manager = requirePermission(PERMISSIONS.CASH_MANAGE)

router.get('/', anyCash, validateQuery(receivableQuerySchema), ReceivableController.getReceivables)
router.post('/', manager, validateBody(createReceivableSchema), ReceivableController.createReceivable)
router.get('/:uuid', anyCash, ReceivableController.getReceivable)
router.put('/:uuid', manager, validateBody(updateReceivableSchema), ReceivableController.updateReceivable)
router.delete('/:uuid', manager, ReceivableController.deleteReceivable)
router.post('/:uuid/payments', recorder, validateBody(receivablePaymentSchema), ReceivableController.addPayment)
router.delete('/:uuid/payments/:payment_uuid', recorder, ReceivableController.deletePayment)

export default router
