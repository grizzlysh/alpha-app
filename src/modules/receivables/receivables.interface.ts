import { PaymentAdjustmentReason, PaymentMethod, PaymentStatus } from '@prisma/client'

/** A credit sale that is (or was) owed, or a debt from before the app. */
export type ReceivableKind = 'SALE' | 'OLD'

export interface ReceivableRow {
  kind: ReceivableKind
  uuid: string
  /** Sale number; null for an old debt. */
  saleNumber: string | null
  customerName: string
  customerPhone: string | null
  amount: number
  paidAmount: number
  adjustmentAmount: number
  outstanding: number
  debtDate: Date
  dueDate: Date | null
  paymentStatus: PaymentStatus
  description: string | null
}

export interface ReceivableListResponse {
  data: ReceivableRow[]
  /** Everything still owed that matches the search, not just this page. */
  totalOutstanding: number
}

export interface ReceivablePaymentResponse {
  uuid: string
  amount: number
  adjustment: number
  adjustmentReason: PaymentAdjustmentReason | null
  paymentMethod: PaymentMethod
  paymentDate: Date
  description: string | null
  createdBy: string | null
  canDelete: boolean
}

export interface ReceivableResponse extends ReceivableRow {
  customer: { uuid: string; name: string }
  createdBy: string | null
  payments: ReceivablePaymentResponse[]
}
