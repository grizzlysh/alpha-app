import { CashEntryType, PlatformRole } from '@prisma/client'
import { NextFunction, Request, Response } from 'express'
import { MESSAGE_CODES } from '@constants/messageCodes'
import { PERMISSIONS } from '@constants/permissions'
import { parseUuid } from '@utils/parseUuid'
import { sendCreated, sendPaginated, sendSuccess } from '@utils/responseHelper'
import { CashViewer } from './cash.interface'
import * as CashService from './cash.service'
import { EntryQueryInput, SummaryQueryInput } from './cash.validation'

export const viewerOf = (req: Request): CashViewer => {
  const has = (p: string): boolean => req.user!.platformRole === PlatformRole.PLATFORM_ADMIN || req.user!.permissions.includes(p)
  const canManage = has(PERMISSIONS.CASH_MANAGE)
  return { userId: req.user!.id, canManage, canRead: canManage || has(PERMISSIONS.CASH_READ) }
}

type Handler = (req: Request, res: Response, next: NextFunction) => Promise<void>

/** Runs an action and passes anything it throws to the error handler. */
export const handle =
  (action: (req: Request, res: Response, pharmacyId: number) => Promise<void>): Handler =>
  async (req, res, next) => {
    try {
      await action(req, res, req.user!.pharmacyId!)
    } catch (err) {
      next(err)
    }
  }
const uuidOf = (req: Request): string => parseUuid(String(req.params.uuid))

export const getSources = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_FETCHED, await CashService.getSources(pharmacyId, viewerOf(req)))
})

export const getAccounts = handle(async (_req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_FETCHED, await CashService.getAccounts(pharmacyId))
})
export const createAccount = handle(async (req, res, pharmacyId) => {
  await CashService.createAccount(pharmacyId, req.body)
  sendCreated(res, MESSAGE_CODES.CASH_SAVED, null)
})
export const updateAccount = handle(async (req, res, pharmacyId) => {
  await CashService.updateAccount(uuidOf(req), pharmacyId, req.body)
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, null)
})
export const setOpeningBalance = handle(async (req, res, pharmacyId) => {
  await CashService.setOpeningBalance(uuidOf(req), pharmacyId, req.body.openingBalance)
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, null)
})
export const deleteAccount = handle(async (req, res, pharmacyId) => {
  await CashService.deleteAccount(uuidOf(req), pharmacyId)
  sendSuccess(res, MESSAGE_CODES.CASH_DELETED, null)
})

export const getCategories = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_FETCHED, await CashService.getCategories(pharmacyId, viewerOf(req), req.query.type as CashEntryType | undefined))
})
export const createCategory = handle(async (req, res, pharmacyId) => {
  sendCreated(res, MESSAGE_CODES.CASH_SAVED, await CashService.createCategory(pharmacyId, req.body))
})
export const updateCategory = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, await CashService.updateCategory(uuidOf(req), pharmacyId, req.body))
})
export const deleteCategory = handle(async (req, res, pharmacyId) => {
  await CashService.deleteCategory(uuidOf(req), pharmacyId)
  sendSuccess(res, MESSAGE_CODES.CASH_DELETED, null)
})

export const getEntries = handle(async (req, res, pharmacyId) => {
  const { data, meta } = await CashService.getEntries(pharmacyId, viewerOf(req), req.query as unknown as EntryQueryInput)
  sendPaginated(res, MESSAGE_CODES.CASH_FETCHED, data, meta)
})
export const createEntry = handle(async (req, res, pharmacyId) => {
  sendCreated(res, MESSAGE_CODES.CASH_SAVED, await CashService.createEntry(pharmacyId, viewerOf(req), req.body))
})
export const createTransfer = handle(async (req, res, pharmacyId) => {
  await CashService.createTransfer(pharmacyId, viewerOf(req), req.body)
  sendCreated(res, MESSAGE_CODES.CASH_SAVED, null)
})
export const approveEntry = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, await CashService.reviewEntry(uuidOf(req), pharmacyId, viewerOf(req), true))
})
export const rejectEntry = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, await CashService.reviewEntry(uuidOf(req), pharmacyId, viewerOf(req), false, req.body.reason))
})
export const repayEntry = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, await CashService.repayEntry(uuidOf(req), pharmacyId, viewerOf(req)))
})
export const voidEntry = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_SAVED, await CashService.voidEntry(uuidOf(req), pharmacyId, viewerOf(req), req.body.reason))
})

export const getSummary = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_FETCHED, await CashService.getSummary(pharmacyId, req.query as SummaryQueryInput))
})
export const getPosition = handle(async (_req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.CASH_FETCHED, await CashService.getPosition(pharmacyId))
})
