import { CashAccountKind, CashEntrySource, CashEntryStatus, CashEntryType } from '@prisma/client'

export interface CashViewer {
  userId: number
  /** Sees every entry and the balances. */
  canRead: boolean
  /** Chooses accounts, reviews, transfers. */
  canManage: boolean
}

export interface CashAccountOption {
  uuid: string
  name: string
  kind: CashAccountKind
  isDefault: boolean
}

export interface CashAccountResponse extends CashAccountOption {
  isActive: boolean
  openingBalance: number
  openingAt: Date | null
  balance: number
  /** Part of the balance that sits in the tills of open shifts. */
  inTills: number
}

export interface CashSourcesResponse {
  accounts: CashAccountOption[]
  /** Tills this user can record income or an expense for. */
  tills: { shiftUuid: string; cashier: string; isMine: boolean }[]
  shiftEnabled: boolean
}

export interface CashCategoryResponse {
  uuid: string
  name: string
  type: CashEntryType
  reminderDay: number | null
  /** Hidden from staff without cash.manage. */
  managerOnly: boolean
  isActive: boolean
}

export interface CashEntryResponse {
  uuid: string
  type: CashEntryType
  source: CashEntrySource
  status: CashEntryStatus
  amount: number
  occurredAt: Date
  note: string | null
  account: { uuid: string; name: string; kind: CashAccountKind }
  category: { uuid: string; name: string } | null
  /** Paid from (or into) the till of this shift. */
  shift: { uuid: string; shiftNumber: string } | null
  /** Number of the sale or invoice behind it, or the other party of a debt. */
  reference: string | null
  counted: boolean
  canVoid: boolean
  reviewNote: string | null
  reviewedBy: string | null
  voidReason: string | null
  createdBy: string | null
  createdAt: Date
}

export interface CashSummaryResponse {
  openingBalance: number
  totalIn: number
  totalOut: number
  closingBalance: number
  breakdown: { type: CashEntryType; source: CashEntrySource; category: string | null; amount: number }[]
}

export interface CashPositionResponse {
  cash: number
  nonCash: number
  receivables: number
  /** Unpaid supplier invoices. */
  payables: number
  /** Other debts. */
  debts: number
  /** Unexpired stock at purchase price. */
  stockValue: number
  /** Expired stock at purchase price: a likely loss, not an asset. */
  expiredStockValue: number
}
