import { PaymentMethod } from '@prisma/client'
import { z } from 'zod'
import { settleAs } from '@utils/settlement'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use YYYY-MM-DD' })
const amount = z.number().positive({ message: 'Amount must be more than 0' }).max(9_999_999_999)
const text = z.string().trim().max(500)

export const createReceivableSchema = z.object({
  customerUuid: z.string().uuid(),
  amount,
  debtDate: day,
  dueDate: day.optional(),
  description: text.optional(),
})
export const updateReceivableSchema = z.object({
  amount: amount.optional(),
  debtDate: day.optional(),
  dueDate: day.nullable().optional(),
  description: text.nullable().optional(),
})
export const receivablePaymentSchema = z.object({
  // 0 only together with settleAs: nothing more is paid, the rest is let go.
  amount: z.number().min(0, { message: 'Amount cannot be negative' }),
  settleAs,
  paymentMethod: z.enum([PaymentMethod.CASH, PaymentMethod.TRANSFER]),
  paymentDate: day,
  description: text.optional(),
})
export const receivableQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(['OPEN', 'OVERDUE', 'PAID']).optional().default('OPEN'),
  /** Where it comes from: a credit sale, or a debt from before the app. */
  kind: z.enum(['SALE', 'OLD']).optional(),
  sortBy: z.enum(['debtDate', 'dueDate', 'name', 'outstanding']).optional().default('debtDate'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('asc'),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(1000).optional().default(25),
})

export type CreateReceivableInput = z.infer<typeof createReceivableSchema>
export type UpdateReceivableInput = z.infer<typeof updateReceivableSchema>
export type ReceivablePaymentInput = z.infer<typeof receivablePaymentSchema>
export type ReceivableQueryInput = z.infer<typeof receivableQuerySchema>
