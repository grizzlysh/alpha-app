import { MESSAGE_CODES } from '@constants/messageCodes'
import { handle } from '@modules/cash/cash.controller'
import { parseUuid } from '@utils/parseUuid'
import { sendCreated, sendSuccess } from '@utils/responseHelper'
import * as PayableService from './payables.service'
import { PayableQueryInput } from './payables.validation'

const uuidOf = (value: unknown): string => parseUuid(String(value))

export const getPayables = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.PAYABLES_FETCHED, await PayableService.getPayables(pharmacyId, req.query as unknown as PayableQueryInput))
})
export const getPayable = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.PAYABLES_FETCHED, await PayableService.getPayable(uuidOf(req.params.uuid), pharmacyId))
})
export const createPayable = handle(async (req, res, pharmacyId) => {
  sendCreated(res, MESSAGE_CODES.PAYABLE_SAVED, await PayableService.createPayable(pharmacyId, req.user!.id, req.body))
})
export const updatePayable = handle(async (req, res, pharmacyId) => {
  sendSuccess(res, MESSAGE_CODES.PAYABLE_SAVED, await PayableService.updatePayable(uuidOf(req.params.uuid), pharmacyId, req.body))
})
export const deletePayable = handle(async (req, res, pharmacyId) => {
  await PayableService.deletePayable(uuidOf(req.params.uuid), pharmacyId)
  sendSuccess(res, MESSAGE_CODES.PAYABLE_DELETED, null)
})
export const addPayment = handle(async (req, res, pharmacyId) => {
  sendCreated(res, MESSAGE_CODES.PAYABLE_PAYMENT_SAVED, await PayableService.addPayment(uuidOf(req.params.uuid), pharmacyId, req.user!.id, req.body))
})
export const deletePayment = handle(async (req, res, pharmacyId) => {
  sendSuccess(
    res,
    MESSAGE_CODES.PAYABLE_PAYMENT_DELETED,
    await PayableService.deletePayment(uuidOf(req.params.uuid), uuidOf(req.params.payment_uuid), pharmacyId)
  )
})
