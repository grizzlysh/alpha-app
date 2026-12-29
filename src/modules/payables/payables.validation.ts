import { PaymentMethod } from '@prisma/client'
import { z } from 'zod'
import { settleAs } from '@utils/settlement'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use YYYY-MM-DD' })
const amount = z.number().positive({ message: 'Amount must be more than 0' }).max(9_999_999_999)
const lender = z.string().trim().min(1, { message: 'Who is owed is required' }).max(120)
const text = z.string().trim().max(500)

export const createPayableSchema = z.object({
  lender,
  amount,
  debtDate: day,
  dueDate: day.optional(),
  description: text.optional(),
  /** Money that came in with the debt, and the cash account it went to. */
  received: z.object({ amount, accountUuid: z.string().uuid() }).optional(),
})
export const updatePayableSchema = z.object({
  lender: lender.optional(),
  amount: amount.optional(),
  debtDate: day.optional(),
  dueDate: day.nullable().optional(),
  description: text.nullable().optional(),
})
export const payablePaymentSchema = z.object({
  // 0 only together with settleAs: nothing more is paid, the rest is let go.
  amount: z.number().min(0, { message: 'Amount cannot be negative' }).max(9_999_999_999),
  settleAs,
  paymentMethod: z.enum([PaymentMethod.CASH, PaymentMethod.TRANSFER]),
  paymentDate: day,
  /** Required when more is paid than what is owed. */
  description: text.optional(),
  accountUuid: z.string().uuid().optional(),
})
export const payableQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(['OPEN', 'OVERDUE', 'PAID']).optional().default('OPEN'),
  kind: z.enum(['INVOICE', 'DEBT']).optional(),
  sortBy: z.enum(['debtDate', 'dueDate', 'name', 'outstanding']).optional().default('debtDate'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('asc'),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(1000).optional().default(25),
})

export type CreatePayableInput = z.infer<typeof createPayableSchema>
export type UpdatePayableInput = z.infer<typeof updatePayableSchema>
export type PayablePaymentInput = z.infer<typeof payablePaymentSchema>
export type PayableQueryInput = z.infer<typeof payableQuerySchema>
