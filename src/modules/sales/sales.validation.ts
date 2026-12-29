import { settleAs } from '@utils/settlement'
import { SaleType, SaleStatus, PaymentStatus } from '@prisma/client'
import { moneyMethod } from '@utils/moneyMethod'
import { z } from 'zod'

const inlinePrescriptionItemSchema = z.object({
  medicineUuid: z.string().uuid().optional(),
  medicineName: z.string().min(1).max(255),
  frequency: z.string().max(50).optional(),
  duration: z.string().max(100).optional(),
  qty: z.number().int().min(1),
  notes: z.string().optional(),
})

export const inlinePrescriptionSchema = z.object({
  doctorUuid: z.string().uuid().optional(),
  prescriptionNumber: z.string().max(100).optional(),
  prescribedAt: z.coerce.date(),
  notes: z.string().optional(),
  items: z.array(inlinePrescriptionItemSchema).min(1),
})

export const createSaleDetailSchema = z.object({
  stockDetailUuid: z.string().trim().uuid({ message: 'Invalid stock detail UUID' }),
  quantityPieces: z.number().int().positive({ message: 'Quantity must be positive' }),
  // Optional: omitted = the stock's list price. A different value needs sales.override_price.
  sellingPrice: z.number().positive({ message: 'Selling price must be positive' }).optional(),
  // Ignored — the server records the list price as the original price.
  originalPrice: z.number().positive().optional(),
  discountPercentage: z.number().min(0).max(100).optional().default(0),
  discountAmount: z.number().min(0).optional().default(0),
  isFefoOverride: z.boolean().optional().default(false),
  // Ignored — derived from the medicine type on the server.
  requiresPrescription: z.boolean().optional(),
})

export const createSalePaymentSchema = z.object({
  paymentMethod: moneyMethod,
  description: z.string().trim().optional(),
})

export const createSaleSchema = z
  .object({
    customerUuid: z.string().trim().uuid().optional(),
    saleType: z.enum(SaleType).optional().default(SaleType.CASH),
    discountPercentage: z.number().min(0).max(100).optional().default(0),
    discountAmount: z.number().min(0).optional().default(0),
    ppnPercentage: z.number().min(0).max(100).optional().default(0),
    ppnAmount: z.number().min(0).optional().default(0),
    // Totals and PPN are computed by the server; these fields are accepted for
    // backward compatibility and ignored.
    totalAmount: z.number().optional(),
    grandTotal: z.number().optional(),
    paidAmount: z.number().min(0).optional().default(0),
    description: z.string().trim().optional(),
    isPending: z.boolean().optional().default(false),
    isPrescription: z.boolean().optional().default(false),
    details: z
      .array(createSaleDetailSchema)
      .min(1, { message: 'At least one item is required' }),
    payment: createSalePaymentSchema.optional(),
    // Credit sales only: what the customer pays right away.
    downPayment: z.object({ amount: z.number().positive(), paymentMethod: moneyMethod }).optional(),
    prescriptionUuid: z.string().trim().uuid().optional(),
    prescription: inlinePrescriptionSchema.optional(),
  })
  .refine((data) => data.isPending || data.saleType !== SaleType.CASH || !!data.payment, {
    message: 'Payment information is required for CASH sales',
    path: ['payment'],
  })
  .refine((data) => data.isPending || !data.isPrescription || !!data.prescriptionUuid || !!data.prescription, {
    message: 'Prescription is required when isPrescription is true',
    path: ['prescription'],
  })

// Used for PATCH /sales/:uuid — always a pending sale, no payment needed
export const updateSaleSchema = z.object({
  customerUuid: z.string().trim().uuid().optional(),
  saleType: z.enum(SaleType).optional().default(SaleType.CASH),
  discountPercentage: z.number().min(0).max(100).optional().default(0),
  discountAmount: z.number().min(0).optional().default(0),
  ppnPercentage: z.number().min(0).max(100).optional().default(0),
  ppnAmount: z.number().min(0).optional().default(0),
  // Computed by the server; accepted for backward compatibility and ignored.
  totalAmount: z.number().optional(),
  grandTotal: z.number().optional(),
  description: z.string().trim().optional(),
  isPrescription: z.boolean().optional().default(false),
  details: z
    .array(createSaleDetailSchema)
    .min(1, { message: 'At least one item is required' }),
  prescriptionUuid: z.string().trim().uuid().optional(),
  prescription: inlinePrescriptionSchema.optional(),
})

export const cancelSaleSchema = z.object({
  description: z.string().trim().min(1, { message: 'Description is required' }),
})

export const addPaymentSchema = z.object({
  // 0 only together with settleAs: nothing more is paid, the rest is let go.
  paidAmount: z.number().min(0, { message: 'Paid amount cannot be negative' }),
  // Settle the debt although the amount differs from what is owed.
  settleAs,
  paymentMethod: moneyMethod,
  paymentDate: z.string().trim().min(1, { message: 'Payment date is required' }),
  description: z.string().trim().optional(),
})

export const saleQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(SaleStatus).optional(),
  saleType: z.enum(SaleType).optional(),
  paymentStatus: z.enum(PaymentStatus).optional(),
  customerUuid: z.string().trim().uuid().optional(),
  dateFrom: z.string().trim().optional(),
  dateTo: z.string().trim().optional(),
  sortBy: z.enum(['saleNumber', 'soldAt', 'totalAmount']).optional().default('soldAt'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('desc'),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(10),
})

export const updatePaymentHistorySchema = z.object({
  paymentMethod: moneyMethod.optional(),
  paymentDate: z.string().trim().min(1).optional(),
  description: z.string().trim().optional(),
})

export type InlinePrescriptionInput = z.infer<typeof inlinePrescriptionSchema>
export type CreateSaleInput = z.infer<typeof createSaleSchema>
export type UpdateSaleInput = z.infer<typeof updateSaleSchema>
export type CancelSaleInput = z.infer<typeof cancelSaleSchema>
export type AddPaymentInput = z.infer<typeof addPaymentSchema>
export type UpdatePaymentHistoryInput = z.infer<typeof updatePaymentHistorySchema>
export type SaleQueryInput = z.infer<typeof saleQuerySchema>
