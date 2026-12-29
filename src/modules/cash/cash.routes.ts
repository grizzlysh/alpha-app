import { Router } from 'express'
import { PERMISSIONS } from '@constants/permissions'
import { authenticate } from '@middlewares/auth'
import { requireAnyPermission, requirePermission, requirePharmacyAccess } from '@middlewares/roleGuard'
import { validateBody, validateQuery } from '@middlewares/validate'
import * as CashController from './cash.controller'
import {
  categoryQuerySchema,
  createAccountSchema,
  createCategorySchema,
  createEntrySchema,
  createTransferSchema,
  entryQuerySchema,
  openingBalanceSchema,
  reasonSchema,
  summaryQuerySchema,
  updateAccountSchema,
  updateCategorySchema,
} from './cash.validation'

// EXPENSES_CREATE records income and expenses for review and sees one's own; CASH_READ sees the whole
// book; CASH_MANAGE also reviews, transfers and keeps accounts and categories.
const router: Router = Router()
router.use(authenticate)
router.use(requirePharmacyAccess)
const reader = requireAnyPermission(PERMISSIONS.CASH_READ, PERMISSIONS.CASH_MANAGE)
const manager = requirePermission(PERMISSIONS.CASH_MANAGE)
const recorder = requireAnyPermission(PERMISSIONS.EXPENSES_CREATE, PERMISSIONS.CASH_MANAGE)
const anyCash = requireAnyPermission(PERMISSIONS.EXPENSES_CREATE, PERMISSIONS.CASH_READ, PERMISSIONS.CASH_MANAGE)

router.get('/sources', requireAnyPermission(PERMISSIONS.EXPENSES_CREATE, PERMISSIONS.CASH_MANAGE, PERMISSIONS.INVOICES_UPDATE), CashController.getSources)
router.get('/summary', reader, validateQuery(summaryQuerySchema), CashController.getSummary)
router.get('/position', reader, CashController.getPosition)

router.get('/accounts', reader, CashController.getAccounts)
router.post('/accounts', manager, validateBody(createAccountSchema), CashController.createAccount)
router.put('/accounts/:uuid', manager, validateBody(updateAccountSchema), CashController.updateAccount)
router.put('/accounts/:uuid/opening-balance', manager, validateBody(openingBalanceSchema), CashController.setOpeningBalance)
router.delete('/accounts/:uuid', manager, CashController.deleteAccount)

router.get('/categories', anyCash, validateQuery(categoryQuerySchema), CashController.getCategories)
router.post('/categories', manager, validateBody(createCategorySchema), CashController.createCategory)
router.put('/categories/:uuid', manager, validateBody(updateCategorySchema), CashController.updateCategory)
router.delete('/categories/:uuid', manager, CashController.deleteCategory)

router.get('/entries', anyCash, validateQuery(entryQuerySchema), CashController.getEntries)
router.post('/entries', recorder, validateBody(createEntrySchema), CashController.createEntry)
router.patch('/entries/:uuid/approve', manager, CashController.approveEntry)
router.patch('/entries/:uuid/reject', manager, validateBody(reasonSchema), CashController.rejectEntry)
router.patch('/entries/:uuid/repaid', manager, CashController.repayEntry)
// The service decides who may take back which entry.
router.patch('/entries/:uuid/void', recorder, validateBody(reasonSchema), CashController.voidEntry)
router.post('/transfers', manager, validateBody(createTransferSchema), CashController.createTransfer)

export default router
