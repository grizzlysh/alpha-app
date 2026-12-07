import { Router } from 'express'
import { authenticate } from '@middlewares/auth'
import { requirePharmacyAccess, requirePermission } from '@middlewares/roleGuard'
import { validateBody, validateQuery } from '@middlewares/validate'
import { PERMISSIONS } from '@constants/permissions'
import { locateQuerySchema, relocateStockSchema } from './inventory.validation'
import {
  getInventoryTreeController,
  getBinItemsController,
  getUnplacedItemsController,
  locateMedicinesController,
  relocateStockController,
  updateCabinetPositionController,
} from './inventory.controller'

const router = Router()

router.use(authenticate, requirePharmacyAccess)

router.get('/tree', requirePermission(PERMISSIONS.STORAGE_READ), getInventoryTreeController)
router.get('/locate', requirePermission(PERMISSIONS.STORAGE_READ), validateQuery(locateQuerySchema), locateMedicinesController)
router.get('/unplaced', requirePermission(PERMISSIONS.STORAGE_READ), getUnplacedItemsController)
router.get('/bins/:uuid/items', requirePermission(PERMISSIONS.STORAGE_READ), getBinItemsController)
router.patch('/stock-details/bin', requirePermission(PERMISSIONS.STORAGE_UPDATE), validateBody(relocateStockSchema), relocateStockController)
router.patch('/cabinets/:uuid/position', requirePermission(PERMISSIONS.STORAGE_UPDATE), updateCabinetPositionController)

export default router
