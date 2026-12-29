import { CashAccount, CashAccountKind, CashEntrySource, CashEntryType, PaymentMethod, Prisma, SaleType } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { DateTime } from 'luxon'
import { BadRequestException } from '@exceptions/BadRequestException'
import { getTimezone } from '@utils/generateDocNumbers'

type Tx = Prisma.TransactionClient

const DEFAULT_ACCOUNTS = [
  { name: 'Brankas', kind: CashAccountKind.CASH },
  { name: 'Bank', kind: CashAccountKind.NON_CASH },
]
/** Money from the owners: recorded by managers only, unless the pharmacy changes it. */
const MANAGER_ONLY = ['Modal', 'Investasi']
const DEFAULT_CATEGORIES: { type: CashEntryType; names: string[] }[] = [
  { type: CashEntryType.IN, names: ['Modal', 'Investasi', 'Hibah', 'Lain-lain'] },
  { type: CashEntryType.OUT, names: ['Listrik', 'Air', 'Telepon & Internet', 'Gaji', 'Sewa', 'Lain-lain'] },
]

/** The accounts and categories every pharmacy starts with. Does nothing once a pharmacy has any. */
export const ensureCashDefaults = async (tx: Tx, pharmacyId: number): Promise<void> => {
  const [accounts, categories] = await Promise.all([
    tx.cashAccount.count({ where: { pharmacyId } }),
    tx.cashCategory.count({ where: { pharmacyId } }),
  ])
  if (accounts === 0) {
    await tx.cashAccount.createMany({ data: DEFAULT_ACCOUNTS.map((a) => ({ ...a, pharmacyId, isDefault: true })), skipDuplicates: true })
  }
  if (categories === 0) {
    await tx.cashCategory.createMany({
      data: DEFAULT_CATEGORIES.flatMap(({ type, names }) => names.map((name) => ({ pharmacyId, type, name, managerOnly: type === CashEntryType.IN && MANAGER_ONLY.includes(name) }))),
      skipDuplicates: true,
    })
  }
}

/** The account that takes payments of this kind. */
export const defaultAccount = async (tx: Tx, pharmacyId: number, kind: CashAccountKind): Promise<CashAccount> => {
  const find = () => tx.cashAccount.findFirst({ where: { pharmacyId, kind, isDefault: true } })
  const account = await find()
  if (account) return account
  await ensureCashDefaults(tx, pharmacyId)
  const created = await find()
  if (!created) throw new BadRequestException('CASH_ACCOUNT_NOT_FOUND')
  return created
}

const kindOf = (method: PaymentMethod): CashAccountKind =>
  method === PaymentMethod.CASH ? CashAccountKind.CASH : CashAccountKind.NON_CASH

/** The cash account a shift's till belongs to. */
export const shiftAccount = async (tx: Tx, pharmacyId: number, shiftId: number): Promise<CashAccount> => {
  const shift = await tx.cashierShift.findUnique({ where: { id: shiftId }, select: { cashAccount: true } })
  return shift?.cashAccount ?? defaultAccount(tx, pharmacyId, CashAccountKind.CASH)
}

/**
 * Money dated before the day the opening balance was counted is already in that
 * balance. Money through a till is always counted: it is in the drawer now.
 */
export const isCounted = (account: Pick<CashAccount, 'countFrom'>, occurredAt: Date, shiftId: number | null): boolean =>
  shiftId !== null || !account.countFrom || occurredAt >= account.countFrom

export const startOfToday = async (): Promise<Date> =>
  DateTime.now().setZone(await getTimezone()).startOf('day').toUTC().toJSDate()

/**
 * Payment forms send a day without a time. For a payment dated the day it was
 * entered, use the moment of entry, so the newest money comes first in the list.
 */
const momentOf = async (paymentDate: Date, enteredAt: Date): Promise<Date> => {
  const zone = await getTimezone()
  const day = (d: Date): string | null => DateTime.fromJSDate(d, { zone }).toISODate()
  return day(paymentDate) === day(enteredAt) ? enteredAt : paymentDate
}

/** Writes (or brings up to date) the entry of a payment on a sale. */
export const syncSalePaymentEntry = async (tx: Tx, historyId: number): Promise<void> => {
  const h = await tx.salePaymentHistory.findUniqueOrThrow({
    where: { id: historyId },
    select: {
      amount: true,
      paymentMethod: true,
      paymentDate: true,
      createdAt: true,
      shiftId: true,
      createdById: true,
      cashEntry: { select: { id: true, account: { select: { kind: true } } } },
      salePayment: { select: { sale: { select: { pharmacyId: true, saleType: true } } } },
    },
  })
  const { pharmacyId, saleType } = h.salePayment.sale
  const kind = kindOf(h.paymentMethod)
  const shiftId = kind === CashAccountKind.CASH ? h.shiftId : null
  const account = shiftId !== null ? await shiftAccount(tx, pharmacyId, shiftId) : await defaultAccount(tx, pharmacyId, kind)
  const occurredAt = await momentOf(h.paymentDate, h.createdAt)

  if (h.cashEntry) {
    // The money stays where it was unless the payment changed kind.
    const moved = h.cashEntry.account.kind !== kind
    await tx.cashEntry.update({
      where: { id: h.cashEntry.id },
      data: {
        amount: h.amount,
        occurredAt,
        ...(moved && { accountId: account.id, shiftId, counted: isCounted(account, occurredAt, shiftId) }),
      },
    })
    return
  }
  if (h.amount.lte(0)) return
  await tx.cashEntry.create({
    data: {
      pharmacyId,
      accountId: account.id,
      type: CashEntryType.IN,
      source: saleType === SaleType.CREDIT ? CashEntrySource.DEBT_PAYMENT : CashEntrySource.SALE,
      amount: h.amount,
      occurredAt,
      shiftId,
      counted: isCounted(account, occurredAt, shiftId),
      salePaymentHistoryId: historyId,
      createdById: h.createdById,
    },
  })
}

/** Writes the entry of a payment on a debt from before the app. */
export const syncReceivablePaymentEntry = async (tx: Tx, paymentId: number): Promise<void> => {
  const p = await tx.receivablePayment.findUniqueOrThrow({
    where: { id: paymentId },
    select: { amount: true, paymentMethod: true, paymentDate: true, createdAt: true, shiftId: true, createdById: true, receivable: { select: { pharmacyId: true } } },
  })
  if (p.amount.lte(0)) return
  const { pharmacyId } = p.receivable
  const kind = kindOf(p.paymentMethod)
  const shiftId = kind === CashAccountKind.CASH ? p.shiftId : null
  const account = shiftId !== null ? await shiftAccount(tx, pharmacyId, shiftId) : await defaultAccount(tx, pharmacyId, kind)
  const occurredAt = await momentOf(p.paymentDate, p.createdAt)
  await tx.cashEntry.create({
    data: {
      pharmacyId,
      accountId: account.id,
      type: CashEntryType.IN,
      source: CashEntrySource.DEBT_PAYMENT,
      amount: p.amount,
      occurredAt,
      shiftId,
      counted: isCounted(account, occurredAt, shiftId),
      receivablePaymentId: paymentId,
      createdById: p.createdById,
    },
  })
}

/** Writes (or brings up to date) the entry of money received with a debt. */
export const syncLoanEntry = async (tx: Tx, payableId: number, received?: { amount: Decimal; accountUuid: string }): Promise<void> => {
  const p = await tx.payable.findUniqueOrThrow({
    where: { id: payableId },
    select: { pharmacyId: true, debtDate: true, createdAt: true, createdById: true, receivedEntry: { select: { id: true, account: true } } },
  })
  const occurredAt = await momentOf(p.debtDate, p.createdAt)
  if (p.receivedEntry) {
    await tx.cashEntry.update({
      where: { id: p.receivedEntry.id },
      data: { occurredAt, counted: isCounted(p.receivedEntry.account, occurredAt, null) },
    })
    return
  }
  if (!received) return
  const account = await tx.cashAccount.findFirst({ where: { uuid: received.accountUuid, pharmacyId: p.pharmacyId, isActive: true } })
  if (!account) throw new BadRequestException('CASH_ACCOUNT_NOT_FOUND')
  await tx.cashEntry.create({
    data: {
      pharmacyId: p.pharmacyId,
      accountId: account.id,
      type: CashEntryType.IN,
      source: CashEntrySource.LOAN,
      amount: received.amount,
      occurredAt,
      counted: isCounted(account, occurredAt, null),
      payableId,
      createdById: p.createdById,
    },
  })
}

/** Writes the entry of a payment on a debt that is not a supplier invoice. */
export const syncPayablePaymentEntry = async (tx: Tx, paymentId: number, accountUuid?: string): Promise<void> => {
  const p = await tx.payablePayment.findUniqueOrThrow({
    where: { id: paymentId },
    select: { amount: true, paymentMethod: true, paymentDate: true, createdAt: true, createdById: true, payable: { select: { pharmacyId: true } } },
  })
  if (p.amount.lte(0)) return
  const { pharmacyId } = p.payable
  const account = await accountForInvoicePayment(tx, pharmacyId, p.paymentMethod, accountUuid)
  const occurredAt = await momentOf(p.paymentDate, p.createdAt)
  await tx.cashEntry.create({
    data: {
      pharmacyId,
      accountId: account.id,
      type: CashEntryType.OUT,
      source: CashEntrySource.LOAN_PAYMENT,
      amount: p.amount,
      occurredAt,
      counted: isCounted(account, occurredAt, null),
      payablePaymentId: paymentId,
      createdById: p.createdById,
    },
  })
}

/** The chosen account, or the default one for the payment method. */
export const accountForInvoicePayment = async (
  tx: Tx,
  pharmacyId: number,
  method: PaymentMethod,
  accountUuid?: string
): Promise<CashAccount> => {
  if (!accountUuid) return defaultAccount(tx, pharmacyId, kindOf(method))
  const account = await tx.cashAccount.findFirst({ where: { uuid: accountUuid, pharmacyId, isActive: true } })
  if (!account) throw new BadRequestException('CASH_ACCOUNT_NOT_FOUND')
  if (account.kind !== kindOf(method)) throw new BadRequestException('CASH_ACCOUNT_KIND_MISMATCH')
  return account
}

/** Writes (or brings up to date) the entry of a payment on a supplier invoice. */
export const syncInvoicePaymentEntry = async (tx: Tx, historyId: number, accountUuid?: string): Promise<void> => {
  const h = await tx.invoicePaymentHistory.findUniqueOrThrow({
    where: { id: historyId },
    select: {
      amount: true,
      paymentMethod: true,
      paymentDate: true,
      createdAt: true,
      createdById: true,
      cashEntry: { select: { id: true, account: true } },
      invoicePayment: { select: { invoice: { select: { pharmacyId: true } } } },
    },
  })
  const { pharmacyId } = h.invoicePayment.invoice
  const keep = h.cashEntry && !accountUuid && h.cashEntry.account.kind === kindOf(h.paymentMethod)
  const account = keep ? h.cashEntry!.account : await accountForInvoicePayment(tx, pharmacyId, h.paymentMethod, accountUuid)
  const occurredAt = await momentOf(h.paymentDate, h.createdAt)
  const fields = { accountId: account.id, amount: h.amount, occurredAt }
  if (h.cashEntry) {
    await tx.cashEntry.update({
      where: { id: h.cashEntry.id },
      data: { ...fields, ...(!keep && { counted: isCounted(account, occurredAt, null) }) },
    })
    return
  }
  if (h.amount.lte(0)) return
  await tx.cashEntry.create({
    data: {
      ...fields,
      pharmacyId,
      type: CashEntryType.OUT,
      source: CashEntrySource.INVOICE,
      counted: isCounted(account, occurredAt, null),
      invoicePaymentHistoryId: historyId,
      createdById: h.createdById,
    },
  })
}

/**
 * Money given back on a refunded or cancelled sale: cash out of the current
 * till (or the cash account), the rest out of the account that received it.
 */
export const recordRefund = async (
  tx: Tx,
  params: { pharmacyId: number; saleId: number; shiftId: number | null; userId: number }
): Promise<void> => {
  const { pharmacyId, saleId, shiftId, userId } = params
  const payments = await tx.salePaymentHistory.findMany({
    where: { salePayment: { saleId } },
    select: { amount: true, paymentMethod: true, cashEntry: { select: { accountId: true, account: true } } },
  })
  const perAccount = new Map<number, { account: CashAccount; amount: Decimal; shiftId: number | null }>()
  for (const p of payments) {
    const kind = kindOf(p.paymentMethod)
    const fromTill = kind === CashAccountKind.CASH ? shiftId : null
    const account = fromTill !== null
      ? await shiftAccount(tx, pharmacyId, fromTill)
      : (p.cashEntry?.account ?? await defaultAccount(tx, pharmacyId, kind))
    const row = perAccount.get(account.id)
    perAccount.set(account.id, { account, shiftId: fromTill, amount: (row?.amount ?? new Decimal(0)).add(p.amount) })
  }
  const occurredAt = new Date()
  for (const { account, amount, shiftId: till } of perAccount.values()) {
    if (amount.lte(0)) continue
    await tx.cashEntry.create({
      data: {
        pharmacyId,
        accountId: account.id,
        type: CashEntryType.OUT,
        source: CashEntrySource.REFUND,
        amount,
        occurredAt,
        shiftId: till,
        counted: isCounted(account, occurredAt, till),
        refundedSaleId: saleId,
        createdById: userId,
      },
    })
  }
}

/** Cash found over or short when a shift is closed. */
export const recordShiftDifference = async (
  tx: Tx,
  params: { pharmacyId: number; shiftId: number; difference: Decimal; note: string | null; userId: number }
): Promise<void> => {
  const { pharmacyId, shiftId, difference, note, userId } = params
  if (difference.isZero()) return
  const account = await shiftAccount(tx, pharmacyId, shiftId)
  await tx.cashEntry.create({
    data: {
      pharmacyId,
      accountId: account.id,
      type: difference.gt(0) ? CashEntryType.IN : CashEntryType.OUT,
      source: CashEntrySource.SHIFT_DIFFERENCE,
      amount: difference.abs(),
      occurredAt: new Date(),
      note,
      shiftId,
      createdById: userId,
    },
  })
}
