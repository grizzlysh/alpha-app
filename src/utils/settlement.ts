import { PaymentAdjustmentReason, PaymentStatus, Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { z } from 'zod'
import { BadRequestException } from '@exceptions/BadRequestException'
import { ConflictException } from '@exceptions/ConflictException'
import { audit } from '@utils/audit'
import { getMoneySettings } from '@utils/moneySettings'

// A bill (supplier invoice, credit sale or old debt) is settled when
// paid + adjustment reaches its total. `paid` is always the real money, so the
// cash book stays right; `adjustment` is what was forgiven (+) or paid too much (−).

/** Sent with a payment to settle the bill although the amount differs from what is owed. */
export const settleAs = z.enum(PaymentAdjustmentReason).optional()

export interface Bill {
  total: Decimal
  paid: Decimal
  adjustment: Decimal
}

export interface SettledPayment {
  paid: Decimal
  adjustmentTotal: Decimal
  status: PaymentStatus
  /** The part of the adjustment that belongs to this payment. */
  adjustment: Decimal
  adjustmentReason: PaymentAdjustmentReason | null
}

/** Locks the bill's payment row, so two payments at the same moment can't both see the old balance. */
export const lockRow = async (
  tx: Prisma.TransactionClient,
  table: 'trx_invoice_payments' | 'trx_sale_payments' | 'trx_receivables' | 'trx_payables',
  id: number
): Promise<void> => {
  await tx.$queryRaw`SELECT id FROM ${Prisma.raw(table)} WHERE id = ${id} FOR UPDATE`
}

export const outstandingOf = (bill: Bill): Decimal => Decimal.max(0, bill.total.sub(bill.paid).sub(bill.adjustment))

export const statusOf = (bill: Bill): PaymentStatus => {
  if (bill.paid.add(bill.adjustment).gte(bill.total)) return PaymentStatus.PAID
  return bill.paid.gt(0) ? PaymentStatus.PARTIAL : PaymentStatus.UNPAID
}

/**
 * Adds a payment to a bill.
 * Too much: only as a rounding, up to PAYMENT_ROUNDING_LIMIT. Except on a debt
 * whose lender may charge for paying late (`overNote`): any amount, with a note.
 * Too little: any amount may be left off, except by a cashier on a patient's
 * debt (`limitShort`), who could otherwise hide money they took.
 * Less than one rupiah either way can't be paid, so it settles by itself.
 */
export const settlePayment = async (
  tx: Prisma.TransactionClient,
  opts: { pharmacyId: number; bill: Bill; amount: number; settleAs?: PaymentAdjustmentReason; limitShort: boolean; overNote?: { text?: string } }
): Promise<SettledPayment> => {
  const { pharmacyId, bill, limitShort } = opts
  const amount = new Decimal(opts.amount.toFixed(2))
  if (amount.lte(0) && !opts.settleAs) throw new BadRequestException('PAYMENT_AMOUNT_REQUIRED')
  const owed = outstandingOf(bill)
  if (owed.isZero()) throw new ConflictException('PAYMENT_ALREADY_SETTLED')

  const difference = owed.sub(amount)
  const negligible = difference.abs().lt(1)
  let adjustment = new Decimal(0)
  let adjustmentReason: PaymentAdjustmentReason | null = null

  if (difference.lt(0) && !negligible && opts.overNote) {
    if (!opts.overNote.text) throw new BadRequestException('PAYMENT_NOTE_REQUIRED')
    const [paid, adjustmentTotal] = [bill.paid.add(amount), bill.adjustment.add(difference)]
    return { paid, adjustmentTotal, adjustment: difference, adjustmentReason: null, status: PaymentStatus.PAID }
  }
  if (difference.lt(0) && !negligible && !opts.settleAs) throw new BadRequestException('PAYMENT_EXCEEDS_BILL')
  if (!difference.isZero() && (negligible || opts.settleAs)) {
    if (!negligible && (difference.lt(0) || limitShort)) {
      const { roundingLimit } = await getMoneySettings(pharmacyId, tx)
      if (difference.abs().gt(roundingLimit)) {
        throw new BadRequestException(difference.lt(0) ? 'PAYMENT_OVER_LIMIT' : 'PAYMENT_SHORT_LIMIT')
      }
    }
    adjustment = difference
    // Paying more than the bill is never a discount.
    adjustmentReason = difference.gt(0) && opts.settleAs ? opts.settleAs : PaymentAdjustmentReason.ROUNDING
  }

  const paid = bill.paid.add(amount)
  const adjustmentTotal = bill.adjustment.add(adjustment)
  return { paid, adjustmentTotal, adjustment, adjustmentReason, status: statusOf({ total: bill.total, paid, adjustment: adjustmentTotal }) }
}

/** The bill after one of its payments is deleted: its adjustment goes with it. */
export const withoutPayment = (bill: Bill, payment: { amount: Decimal; adjustment: Decimal }): Bill & { status: PaymentStatus } => {
  const next: Bill = {
    total: bill.total,
    paid: Decimal.max(0, bill.paid.sub(payment.amount)),
    adjustment: bill.adjustment.sub(payment.adjustment),
  }
  return { ...next, status: statusOf(next) }
}

/** A bill settled for a different amount is worth a line in the audit log. */
export const auditSettlement = async (
  tx: Prisma.TransactionClient,
  opts: { pharmacyId: number; entityType: string; entityUuid: string; entityLabel: string; amount: number; settled: SettledPayment; note?: string }
): Promise<void> => {
  const { settled, amount, note, ...entity } = opts
  if (settled.adjustment.abs().lt(1)) return
  await audit(tx, {
    action: 'payments.adjust',
    ...entity,
    metadata: { amount: String(amount), difference: settled.adjustment.toString(), reason: settled.adjustmentReason ?? note },
  })
}
