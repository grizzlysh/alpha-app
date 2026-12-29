import { MESSAGE_CODES } from '@constants/messageCodes'
import { handle, viewerOf } from '@modules/cash/cash.controller'
import { parseUuid } from '@utils/parseUuid'
import { sendCreated, sendSuccess } from '@utils/responseHelper'
import * as ReceivableService from './receivables.service'
import { ReceivableQueryInput } from './receivables.validation'

const uuidOf = (value: unknown): string => parseUuid(String(value))

export const getReceivables = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.RECEIVABLES_FETCHED, await ReceivableService.getReceivables(pharmacyId, req.query as unknown as ReceivableQueryInput))
})
export const getReceivable = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.RECEIVABLES_FETCHED, await ReceivableService.getReceivable(uuidOf(req.params.uuid), pharmacyId, viewerOf(req)))
})
export const createReceivable = handle(async (req, res, pharmacyId) => {
  sendCreated(res, MESSAGE_CODES.RECEIVABLE_SAVED, await ReceivableService.createReceivable(pharmacyId, viewerOf(req), req.body))
})
export const updateReceivable = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.RECEIVABLE_SAVED, await ReceivableService.updateReceivable(uuidOf(req.params.uuid), pharmacyId, viewerOf(req), req.body))
})
export const deleteReceivable = handle(async (req, res, pharmacyId) => {
  await ReceivableService.deleteReceivable(uuidOf(req.params.uuid), pharmacyId)
  sendSuccess(res, MESSAGE_CODES.RECEIVABLE_DELETED, null)
})
export const addPayment = handle(async (req, res, pharmacyId) => {
  sendCreated(res, MESSAGE_CODES.RECEIVABLE_PAYMENT_SAVED, await ReceivableService.addPayment(uuidOf(req.params.uuid), pharmacyId, viewerOf(req), req.body))
})
export const deletePayment = handle(async (req, res, pharmacyId) => {
  sendSuccess(
    res,
    MESSAGE_CODES.RECEIVABLE_PAYMENT_DELETED,
    await ReceivableService.deletePayment(uuidOf(req.params.uuid), uuidOf(req.params.payment_uuid), pharmacyId, viewerOf(req))
  )
})
