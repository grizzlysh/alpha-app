import { Request, Response, NextFunction } from 'express'
import { sendSuccess, sendNoContent } from '@utils/responseHelper'
import { MESSAGE_CODES } from '@constants/messageCodes'
import { parseUuid } from '@utils/parseUuid'
import { LocateQueryInput, RelocateStockInput, updateCabinetPositionSchema } from './inventory.validation'
import {
  getInventoryTree,
  getBinItems,
  getUnplacedItems,
  locateMedicines,
  relocateStock,
  updateCabinetPosition,
} from './inventory.service'

export const getInventoryTreeController = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const data = await getInventoryTree(req.user!.pharmacyId!)
    sendSuccess(res, MESSAGE_CODES.INVENTORY_TREE_FETCHED, data)
  } catch (err) { next(err) }
}

export const getBinItemsController = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const data = await getBinItems(parseUuid(req.params.uuid as string), req.user!.pharmacyId!)
    sendSuccess(res, MESSAGE_CODES.INVENTORY_BIN_ITEMS_FETCHED, data)
  } catch (err) { next(err) }
}

export const getUnplacedItemsController = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const data = await getUnplacedItems(req.user!.pharmacyId!)
    sendSuccess(res, MESSAGE_CODES.INVENTORY_BIN_ITEMS_FETCHED, data)
  } catch (err) { next(err) }
}

export const locateMedicinesController = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { search } = req.query as unknown as LocateQueryInput
    const data = await locateMedicines(search, req.user!.pharmacyId!)
    sendSuccess(res, MESSAGE_CODES.INVENTORY_LOCATE_FETCHED, data)
  } catch (err) { next(err) }
}

export const relocateStockController = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await relocateStock(req.body as RelocateStockInput, req.user!.pharmacyId!, req.user!.id)
    sendNoContent(res, MESSAGE_CODES.INVENTORY_STOCK_RELOCATED)
  } catch (err) { next(err) }
}

export const updateCabinetPositionController = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const body = updateCabinetPositionSchema.parse(req.body)
    await updateCabinetPosition(parseUuid(req.params.uuid as string), body, req.user!.pharmacyId!, req.user!.id)
    sendNoContent(res, MESSAGE_CODES.INVENTORY_CABINET_POSITION_UPDATED)
  } catch (err) { next(err) }
}
