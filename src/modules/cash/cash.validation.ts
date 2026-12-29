import { CashAccountKind, CashEntrySource, CashEntryStatus, CashEntryType } from '@prisma/client'
import { z } from 'zod'

const MAX = 100_000_000_000
const amount = z.coerce.number().positive({ message: 'Amount must be more than 0' }).max(MAX)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use YYYY-MM-DD' })
const name = z.string().trim().min(1, { message: 'Name is required' }).max(60)
const note = z.string().trim().max(500).optional()
const reason = z.string().trim().min(1, { message: 'A reason is required' }).max(500)

export const createAccountSchema = z.object({
  name,
  kind: z.enum(CashAccountKind),
  openingBalance: z.coerce.number().min(0).max(MAX).optional().default(0),
})
export const updateAccountSchema = z.object({
  name: name.optional(),
  isActive: z.boolean().optional(),
  // Making an account the default takes it over from the current one.
  isDefault: z.literal(true).optional(),
})
export const openingBalanceSchema = z.object({ openingBalance: z.coerce.number().min(0).max(MAX) })

const reminderDay = z.number().int().min(1).max(31).nullable().optional()
export const createCategorySchema = z.object({ name, type: z.enum(CashEntryType), reminderDay, managerOnly: z.boolean().optional() })
export const updateCategorySchema = z.object({ name: name.optional(), isActive: z.boolean().optional(), reminderDay, managerOnly: z.boolean().optional() })
export const categoryQuerySchema = z.object({ type: z.enum(CashEntryType).optional() })

export const createEntrySchema = z.object({
  type: z.enum(CashEntryType),
  categoryUuid: z.string().uuid(),
  amount,
  date: day.optional(),
  note,
  // Where the money is taken from or put: an account, or the till of an open shift.
  // Ignored for staff without cash.manage (their own till, or the cash account).
  accountUuid: z.string().uuid().optional(),
  shiftUuid: z.string().uuid().optional(),
})
export const createTransferSchema = z
  .object({ fromUuid: z.string().uuid(), toUuid: z.string().uuid(), amount, date: day.optional(), note })
  .refine((d) => d.fromUuid !== d.toUuid, { message: 'Choose two different accounts', path: ['toUuid'] })
export const reasonSchema = z.object({ reason })

export const entryQuerySchema = z.object({
  search: z.string().trim().optional(),
  type: z.enum(CashEntryType).optional(),
  source: z.enum(CashEntrySource).optional(),
  status: z.enum(CashEntryStatus).optional(),
  accountUuid: z.string().uuid().optional(),
  categoryUuid: z.string().uuid().optional(),
  dateFrom: day.optional(),
  dateTo: day.optional(),
  sortBy: z.enum(['occurredAt', 'amount']).optional().default('occurredAt'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('desc'),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(1000).optional().default(25),
})
export const summaryQuerySchema = z.object({
  dateFrom: day.optional(),
  dateTo: day.optional(),
  accountUuid: z.string().uuid().optional(),
})

export type CreateAccountInput = z.infer<typeof createAccountSchema>
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>
export type CreateCategoryInput = z.infer<typeof createCategorySchema>
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>
export type CreateEntryInput = z.infer<typeof createEntrySchema>
export type CreateTransferInput = z.infer<typeof createTransferSchema>
export type EntryQueryInput = z.infer<typeof entryQuerySchema>
export type SummaryQueryInput = z.infer<typeof summaryQuerySchema>
