import { PaymentAdjustmentReason, PaymentMethod, PaymentStatus } from '@prisma/client'

/** A supplier invoice, or any other debt (a loan, or from before the app). */
export type PayableKind = 'INVOICE' | 'DEBT'

export interface PayableRow {
  kind: PayableKind
  uuid: string
  /** Invoice number; null for another debt. */
  invoiceNumber: string | null
  /** The distributor or the lender. */
  name: string
  amount: number
  paidAmount: number
  adjustmentAmount: number
  outstanding: number
  debtDate: Date
  dueDate: Date | null
  paymentStatus: PaymentStatus
  description: string | null
}

export interface PayableListResponse {
  data: PayableRow[]
  /** Everything still owed that matches the filters, not just this page. */
  totalOutstanding: number
}

export interface PayablePaymentResponse {
  uuid: string
  amount: number
  adjustment: number
  adjustmentReason: PaymentAdjustmentReason | null
  paymentMethod: PaymentMethod
  paymentDate: Date
  description: string | null
  createdBy: string | null
}

export interface PayableResponse extends PayableRow {
  /** Money that came into the cash book with the debt. */
  received: { amount: number; account: string } | null
  createdBy: string | null
  payments: PayablePaymentResponse[]
}
