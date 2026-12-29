import { randomUUID } from 'crypto'
import {
  CashAccount,
  CashAccountKind,
  CashEntrySource,
  CashEntryStatus,
  CashEntryType,
  PaymentStatus,
  Prisma,
  SaleStatus,
  SaleType,
  ShiftStatus,
} from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { DateTime } from 'luxon'
import { prisma } from '@config/db'
import { BadRequestException } from '@exceptions/BadRequestException'
import { ConflictException } from '@exceptions/ConflictException'
import { ForbiddenException } from '@exceptions/ForbiddenException'
import { NotFoundException } from '@exceptions/NotFoundException'
import { PaginationMeta } from '@interfaces/common.interface'
import { computeSummary, lockShift } from '@modules/shifts/shifts.service'
import { audit } from '@utils/audit'
import { refreshCashAlerts } from '@utils/cashAlerts'
import { defaultAccount, isCounted, shiftAccount, startOfToday } from '@utils/cashBook'
import { getShiftSettings, shiftForMoney } from '@utils/cashierShift'
import { getTimezone } from '@utils/generateDocNumbers'
import {
  CashAccountResponse,
  CashCategoryResponse,
  CashEntryResponse,
  CashPositionResponse,
  CashSourcesResponse,
  CashSummaryResponse,
  CashViewer,
} from './cash.interface'
import {
  CreateAccountInput,
  CreateCategoryInput,
  CreateEntryInput,
  CreateTransferInput,
  EntryQueryInput,
  SummaryQueryInput,
  UpdateAccountInput,
  UpdateCategoryInput,
} from './cash.validation'

type Tx = Prisma.TransactionClient
type Db = Tx | typeof prisma

const ZERO = new Decimal(0)
const num = (d: Decimal | null | undefined): number => (d ? parseFloat(d.toString()) : 0)
const money = (n: number): Decimal => new Decimal(n.toFixed(2))

/** Entries that make up a balance. */
const COUNTED: Prisma.CashEntryWhereInput = { counted: true, status: { not: CashEntryStatus.VOID } }

const rethrowDuplicate = (e: unknown): never => {
  if ((e as { code?: string } | null)?.code === 'P2002') throw new ConflictException('CASH_NAME_TAKEN')
  throw e
}

/** The moment an entry is dated: now for today, midday for an earlier day. */
const entryDate = async (date: string | undefined): Promise<Date> => {
  const now = DateTime.now().setZone(await getTimezone())
  if (!date || date === now.toISODate()) return now.toJSDate()
  const day = DateTime.fromISO(date, { zone: now.zone })
  if (!day.isValid || day > now) throw new BadRequestException('CASH_DATE_IN_FUTURE')
  return day.set({ hour: 12 }).toJSDate()
}

const dateRange = async (from?: string, to?: string): Promise<{ gte?: Date; lte?: Date }> => {
  const zone = await getTimezone()
  return {
    ...(from && { gte: DateTime.fromISO(from, { zone }).startOf('day').toJSDate() }),
    ...(to && { lte: DateTime.fromISO(to, { zone }).endOf('day').toJSDate() }),
  }
}

// ── Accounts ──────────────────────────────────────────

const signedSums = async (db: Db, where: Prisma.CashEntryWhereInput): Promise<Map<number, Decimal>> => {
  const rows = await db.cashEntry.groupBy({ by: ['accountId', 'type'], where: { ...COUNTED, ...where }, _sum: { amount: true } })
  const sums = new Map<number, Decimal>()
  for (const r of rows) {
    const amount = r._sum.amount ?? ZERO
    sums.set(r.accountId, (sums.get(r.accountId) ?? ZERO).add(r.type === CashEntryType.IN ? amount : amount.neg()))
  }
  return sums
}

/** Cash expected in the tills of open shifts, per cash account. */
const cashInTills = async (pharmacyId: number): Promise<Map<number, Decimal>> => {
  const shifts = await prisma.cashierShift.findMany({
    where: { pharmacyId, status: ShiftStatus.OPEN, cashAccountId: { not: null } },
    select: { id: true, openingCash: true, cashAccountId: true },
  })
  const tills = new Map<number, Decimal>()
  for (const s of shifts) {
    const { expectedCash } = await computeSummary(prisma, s.id, s.openingCash)
    tills.set(s.cashAccountId!, (tills.get(s.cashAccountId!) ?? ZERO).add(expectedCash))
  }
  return tills
}

export const getAccounts = async (pharmacyId: number): Promise<CashAccountResponse[]> => {
  const [accounts, sums, tills] = await Promise.all([
    prisma.cashAccount.findMany({
      where: { pharmacyId },
      orderBy: [{ kind: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    }),
    signedSums(prisma, { pharmacyId }),
    cashInTills(pharmacyId),
  ])
  return accounts.map((a) => ({
    uuid: a.uuid,
    name: a.name,
    kind: a.kind,
    isDefault: a.isDefault,
    isActive: a.isActive,
    openingBalance: num(a.openingBalance),
    openingAt: a.openingAt,
    balance: num(a.openingBalance.add(sums.get(a.id) ?? ZERO)),
    inTills: num(tills.get(a.id)),
  }))
}

const findAccount = async (db: Db, uuid: string, pharmacyId: number): Promise<CashAccount> => {
  const account = await db.cashAccount.findFirst({ where: { uuid, pharmacyId } })
  if (!account) throw new NotFoundException('CASH_ACCOUNT_NOT_FOUND')
  return account
}

const findActiveAccount = async (db: Db, uuid: string, pharmacyId: number): Promise<CashAccount> => {
  const account = await findAccount(db, uuid, pharmacyId)
  if (!account.isActive) throw new BadRequestException('CASH_ACCOUNT_INACTIVE')
  return account
}

export const createAccount = async (pharmacyId: number, data: CreateAccountInput): Promise<void> => {
  const countFrom = await startOfToday()
  await prisma
    .$transaction(async (tx) => {
      const account = await tx.cashAccount.create({
        data: { pharmacyId, name: data.name, kind: data.kind, openingBalance: money(data.openingBalance), openingAt: new Date(), countFrom },
      })
      await audit(tx, { action: 'cash.account_create', entityType: 'cash_account', entityUuid: account.uuid, entityLabel: account.name, pharmacyId, metadata: { kind: data.kind, openingBalance: data.openingBalance } })
    })
    .catch(rethrowDuplicate)
}

export const updateAccount = async (uuid: string, pharmacyId: number, data: UpdateAccountInput): Promise<void> => {
  await prisma
    .$transaction(async (tx) => {
      const account = await findAccount(tx, uuid, pharmacyId)
      const isDefault = data.isDefault ?? account.isDefault
      const isActive = data.isActive ?? account.isActive
      // Payments need somewhere to go, so the default stays active.
      if (isDefault && !isActive) throw new BadRequestException('CASH_DEFAULT_ACCOUNT_ACTIVE')
      if (data.isDefault && !account.isDefault) {
        await tx.cashAccount.updateMany({ where: { pharmacyId, kind: account.kind, isDefault: true }, data: { isDefault: false } })
      }
      await tx.cashAccount.update({ where: { id: account.id }, data: { name: data.name, isActive, isDefault } })
      await audit(tx, { action: 'cash.account_update', entityType: 'cash_account', entityUuid: uuid, entityLabel: data.name ?? account.name, pharmacyId, metadata: { ...data } })
    })
    .catch(rethrowDuplicate)
}

/**
 * Fills in what the account holds. The first time also marks the moment the
 * money was counted: everything recorded before is already in that amount.
 * Later calls only correct the amount.
 */
export const setOpeningBalance = async (uuid: string, pharmacyId: number, openingBalance: number): Promise<void> => {
  const countFrom = await startOfToday()
  await prisma.$transaction(async (tx) => {
    const account = await findAccount(tx, uuid, pharmacyId)
    await tx.cashAccount.update({
      where: { id: account.id },
      data: { openingBalance: money(openingBalance), ...(!account.openingAt && { openingAt: new Date(), countFrom }) },
    })
    if (!account.openingAt) await tx.cashEntry.updateMany({ where: { accountId: account.id }, data: { counted: false } })
    await audit(tx, {
      action: 'cash.opening_balance',
      entityType: 'cash_account',
      entityUuid: uuid,
      entityLabel: account.name,
      pharmacyId,
      changes: { openingBalance: { from: account.openingBalance.toString(), to: openingBalance.toFixed(2) } },
    })
  })
}

export const deleteAccount = async (uuid: string, pharmacyId: number): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const account = await findAccount(tx, uuid, pharmacyId)
    if (account.isDefault) throw new BadRequestException('CASH_DEFAULT_ACCOUNT_ACTIVE')
    const [entries, shifts] = await Promise.all([
      tx.cashEntry.count({ where: { accountId: account.id } }),
      tx.cashierShift.count({ where: { cashAccountId: account.id } }),
    ])
    if (entries + shifts > 0) throw new ConflictException('CASH_ACCOUNT_IN_USE')
    await tx.cashAccount.delete({ where: { id: account.id } })
    await audit(tx, { action: 'cash.account_delete', entityType: 'cash_account', entityUuid: uuid, entityLabel: account.name, pharmacyId })
  })
}

/** What the forms offer to pay from: names only, no balances. */
export const getSources = async (pharmacyId: number, viewer: CashViewer): Promise<CashSourcesResponse> => {
  const [accounts, shifts, settings] = await Promise.all([
    prisma.cashAccount.findMany({
      where: { pharmacyId, isActive: true },
      orderBy: [{ kind: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      select: { uuid: true, name: true, kind: true, isDefault: true },
    }),
    prisma.cashierShift.findMany({
      where: { pharmacyId, status: ShiftStatus.OPEN, ...(!viewer.canManage && { userId: viewer.userId }) },
      orderBy: [{ user: { name: 'asc' } }, { id: 'asc' }],
      select: { uuid: true, userId: true, user: { select: { name: true } } },
    }),
    getShiftSettings(pharmacyId),
  ])
  return {
    accounts,
    tills: shifts.map((s) => ({ shiftUuid: s.uuid, cashier: s.user.name, isMine: s.userId === viewer.userId })),
    shiftEnabled: settings.enabled,
  }
}

// ── Categories ────────────────────────────────────────

const categorySelect = { uuid: true, name: true, type: true, reminderDay: true, managerOnly: true, isActive: true } satisfies Prisma.CashCategorySelect

export const getCategories = async (pharmacyId: number, viewer: CashViewer, type?: CashEntryType): Promise<CashCategoryResponse[]> =>
  prisma.cashCategory.findMany({
    where: { pharmacyId, ...(type && { type }), ...(!viewer.canRead && !viewer.canManage && { managerOnly: false }) },
    orderBy: [{ type: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    select: categorySelect,
  })

export const createCategory = async (pharmacyId: number, data: CreateCategoryInput): Promise<CashCategoryResponse> => {
  const reminderDay = data.type === CashEntryType.OUT ? (data.reminderDay ?? null) : null
  try {
    const category = await prisma.cashCategory.create({ data: { pharmacyId, name: data.name, type: data.type, reminderDay, managerOnly: data.managerOnly }, select: categorySelect })
    await refreshCashAlerts(pharmacyId)
    return category
  } catch (e) {
    return rethrowDuplicate(e)
  }
}

const findCategory = async (uuid: string, pharmacyId: number): Promise<{ id: number; type: CashEntryType }> => {
  const category = await prisma.cashCategory.findFirst({ where: { uuid, pharmacyId }, select: { id: true, type: true } })
  if (!category) throw new NotFoundException('CASH_CATEGORY_NOT_FOUND')
  return category
}

export const updateCategory = async (uuid: string, pharmacyId: number, data: UpdateCategoryInput): Promise<CashCategoryResponse> => {
  const { id, type } = await findCategory(uuid, pharmacyId)
  try {
    const category = await prisma.cashCategory.update({
      where: { id },
      data: { name: data.name, isActive: data.isActive, managerOnly: data.managerOnly, ...(type === CashEntryType.OUT && { reminderDay: data.reminderDay }) },
      select: categorySelect,
    })
    await refreshCashAlerts(pharmacyId)
    return category
  } catch (e) {
    return rethrowDuplicate(e)
  }
}

export const deleteCategory = async (uuid: string, pharmacyId: number): Promise<void> => {
  const { id } = await findCategory(uuid, pharmacyId)
  if ((await prisma.cashEntry.count({ where: { categoryId: id } })) > 0) throw new ConflictException('CASH_CATEGORY_IN_USE')
  await prisma.cashCategory.delete({ where: { id } })
  await refreshCashAlerts(pharmacyId)
}

// ── Entries ───────────────────────────────────────────

const entrySelect = {
  id: true,
  uuid: true,
  type: true,
  source: true,
  status: true,
  amount: true,
  occurredAt: true,
  note: true,
  counted: true,
  reviewNote: true,
  voidReason: true,
  createdAt: true,
  createdById: true,
  account: { select: { uuid: true, name: true, kind: true } },
  category: { select: { uuid: true, name: true } },
  shift: { select: { uuid: true, shiftNumber: true, status: true } },
  salePaymentHistory: { select: { salePayment: { select: { sale: { select: { saleNumber: true } } } } } },
  invoicePaymentHistory: { select: { invoicePayment: { select: { invoice: { select: { invoiceNumber: true } } } } } },
  refundedSale: { select: { saleNumber: true } },
  receivablePayment: { select: { receivable: { select: { customer: { select: { name: true } } } } } },
  payablePayment: { select: { payable: { select: { lender: true } } } },
  payable: { select: { lender: true } },
  createdByUser: { select: { name: true } },
  reviewedByUser: { select: { name: true } },
} satisfies Prisma.CashEntrySelect

type EntryRow = Prisma.CashEntryGetPayload<{ select: typeof entrySelect }>

/**
 * Typed-in entries can be taken back: by a manager, or by the person who typed
 * them while nobody has reviewed them. Not once the till's shift is closed:
 * its count is settled.
 */
const isVoidable = (e: Pick<EntryRow, 'source' | 'status' | 'createdById' | 'shift'>, viewer: CashViewer): boolean => {
  if (e.shift?.status === ShiftStatus.CLOSED) return false
  if (e.status === CashEntryStatus.PENDING) return viewer.canManage || e.createdById === viewer.userId
  const typedIn = e.source === CashEntrySource.MANUAL || e.source === CashEntrySource.TRANSFER
  return viewer.canManage && typedIn && e.status === CashEntryStatus.APPROVED
}

const formatEntry = (e: EntryRow, viewer: CashViewer): CashEntryResponse => ({
  uuid: e.uuid,
  type: e.type,
  source: e.source,
  status: e.status,
  amount: num(e.amount),
  occurredAt: e.occurredAt,
  note: e.note,
  account: e.account,
  category: e.category,
  shift: e.shift && { uuid: e.shift.uuid, shiftNumber: e.shift.shiftNumber },
  reference:
    e.salePaymentHistory?.salePayment.sale.saleNumber ??
    e.invoicePaymentHistory?.invoicePayment.invoice.invoiceNumber ??
    e.refundedSale?.saleNumber ??
    e.receivablePayment?.receivable.customer.name ??
    e.payablePayment?.payable.lender ??
    e.payable?.lender ??
    null,
  counted: e.counted,
  canVoid: isVoidable(e, viewer),
  reviewNote: e.reviewNote,
  reviewedBy: e.reviewedByUser?.name ?? null,
  voidReason: e.voidReason,
  createdBy: e.createdByUser?.name ?? null,
  createdAt: e.createdAt,
})

export const getEntries = async (
  pharmacyId: number,
  viewer: CashViewer,
  query: EntryQueryInput
): Promise<{ data: CashEntryResponse[]; meta: PaginationMeta }> => {
  const { search, type, source, status, accountUuid, categoryUuid, dateFrom, dateTo, sortBy, sortOrder, page, limit } = query
  const contains = { contains: search, mode: 'insensitive' as const }
  const where: Prisma.CashEntryWhereInput = {
    pharmacyId,
    // Staff who can only record entries see just their own.
    ...(!viewer.canRead && { createdById: viewer.userId }),
    ...(viewer.canRead ? source && { source } : { source: CashEntrySource.MANUAL }),
    ...(type && { type }),
    ...(status && { status }),
    ...(accountUuid && { account: { uuid: accountUuid } }),
    ...(categoryUuid && { category: { uuid: categoryUuid } }),
    ...((dateFrom || dateTo) && { occurredAt: await dateRange(dateFrom, dateTo) }),
    ...(search && {
      OR: [
        { note: contains },
        { category: { name: contains } },
        { salePaymentHistory: { salePayment: { sale: { saleNumber: contains } } } },
        { invoicePaymentHistory: { invoicePayment: { invoice: { invoiceNumber: contains } } } },
        { refundedSale: { saleNumber: contains } },
        { receivablePayment: { receivable: { customer: { name: contains } } } },
        { payablePayment: { payable: { lender: contains } } },
        { payable: { lender: contains } },
      ],
    }),
  }
  const [rows, total] = await prisma.$transaction([
    prisma.cashEntry.findMany({
      where,
      select: entrySelect,
      orderBy: [{ [sortBy]: sortOrder }, { id: sortOrder }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.cashEntry.count({ where }),
  ])
  return { data: rows.map((r) => formatEntry(r, viewer)), meta: { total, page, limit, totalPages: Math.ceil(total / limit) } }
}

const getEntry = async (uuid: string, viewer: CashViewer): Promise<CashEntryResponse> =>
  formatEntry(await prisma.cashEntry.findUniqueOrThrow({ where: { uuid }, select: entrySelect }), viewer)

/** Where a typed-in entry takes its money from or puts it. */
const resolvePlace = async (
  tx: Tx,
  pharmacyId: number,
  viewer: CashViewer,
  data: CreateEntryInput
): Promise<{ account: CashAccount; shiftId: number | null }> => {
  if (!viewer.canManage) {
    // Staff: their own till when shifts are on, otherwise the cash account.
    const { enabled } = await getShiftSettings(pharmacyId, tx)
    const shiftId = await shiftForMoney(tx, pharmacyId, viewer.userId, enabled)
    const account = shiftId !== null
      ? await shiftAccount(tx, pharmacyId, shiftId)
      : await defaultAccount(tx, pharmacyId, CashAccountKind.CASH)
    return { account, shiftId }
  }
  if (data.shiftUuid) {
    const shift = await tx.cashierShift.findFirst({ where: { uuid: data.shiftUuid, pharmacyId }, select: { id: true, status: true } })
    if (!shift) throw new NotFoundException('SHIFT_NOT_FOUND')
    if (shift.status !== ShiftStatus.OPEN) throw new BadRequestException('SHIFT_ALREADY_CLOSED')
    return { account: await shiftAccount(tx, pharmacyId, shift.id), shiftId: shift.id }
  }
  if (!data.accountUuid) throw new BadRequestException('CASH_ACCOUNT_REQUIRED')
  return { account: await findActiveAccount(tx, data.accountUuid, pharmacyId), shiftId: null }
}

export const createEntry = async (pharmacyId: number, viewer: CashViewer, data: CreateEntryInput): Promise<CashEntryResponse> => {
  const date = await entryDate(data.date)
  const uuid = await prisma.$transaction(async (tx) => {
    const category = await tx.cashCategory.findFirst({ where: { uuid: data.categoryUuid, pharmacyId, type: data.type, isActive: true } })
    if (!category) throw new BadRequestException('CASH_CATEGORY_NOT_FOUND')
    if (category.managerOnly && !viewer.canManage) throw new ForbiddenException('CASH_CATEGORY_MANAGER_ONLY')
    const { account, shiftId } = await resolvePlace(tx, pharmacyId, viewer, data)
    const amount = money(data.amount)
    // Cash enters or leaves the till at the moment it is recorded.
    const occurredAt = shiftId !== null ? new Date() : date

    if (shiftId !== null) {
      await lockShift(tx, shiftId)
      const shift = await tx.cashierShift.findUniqueOrThrow({ where: { id: shiftId }, select: { openingCash: true, status: true } })
      if (shift.status !== ShiftStatus.OPEN) throw new BadRequestException('SHIFT_ALREADY_CLOSED')
      if (data.type === CashEntryType.OUT) {
        const { expectedCash } = await computeSummary(tx, shiftId, shift.openingCash)
        if (amount.gt(expectedCash)) throw new BadRequestException('SHIFT_CASH_OUT_EXCEEDS')
      }
    }

    const entry = await tx.cashEntry.create({
      data: {
        pharmacyId,
        accountId: account.id,
        type: data.type,
        source: CashEntrySource.MANUAL,
        status: viewer.canManage ? CashEntryStatus.APPROVED : CashEntryStatus.PENDING,
        amount,
        occurredAt,
        note: data.note || null,
        categoryId: category.id,
        shiftId,
        counted: isCounted(account, occurredAt, shiftId),
        createdById: viewer.userId,
      },
      select: { uuid: true },
    })
    await audit(tx, {
      action: data.type === CashEntryType.IN ? 'cash.income' : 'cash.expense',
      entityType: 'cash_entry',
      entityUuid: entry.uuid,
      entityLabel: category.name,
      pharmacyId,
      metadata: { amount: data.amount, account: account.name, fromTill: shiftId !== null, note: data.note },
    })
    return entry.uuid
  })
  await refreshCashAlerts(pharmacyId)
  return getEntry(uuid, viewer)
}

export const createTransfer = async (pharmacyId: number, viewer: CashViewer, data: CreateTransferInput): Promise<void> => {
  const occurredAt = await entryDate(data.date)
  await prisma.$transaction(async (tx) => {
    const from = await findActiveAccount(tx, data.fromUuid, pharmacyId)
    const to = await findActiveAccount(tx, data.toUuid, pharmacyId)
    const transferUuid = randomUUID()
    const half = (account: CashAccount, type: CashEntryType): Prisma.CashEntryCreateManyInput => ({
      pharmacyId,
      accountId: account.id,
      type,
      source: CashEntrySource.TRANSFER,
      amount: money(data.amount),
      occurredAt,
      note: data.note || null,
      counted: isCounted(account, occurredAt, null),
      transferUuid,
      createdById: viewer.userId,
    })
    await tx.cashEntry.createMany({ data: [half(from, CashEntryType.OUT), half(to, CashEntryType.IN)] })
    await audit(tx, { action: 'cash.transfer', entityType: 'cash_entry', entityUuid: transferUuid, entityLabel: `${from.name} → ${to.name}`, pharmacyId, metadata: { amount: data.amount, note: data.note } })
  })
}

// ── Review ────────────────────────────────────────────

/** Changes an entry's status only if it still has the expected one (two reviewers at once: one wins). */
const changeStatus = async (
  tx: Tx,
  uuid: string,
  pharmacyId: number,
  from: CashEntryStatus,
  data: Prisma.CashEntryUncheckedUpdateManyInput
): Promise<void> => {
  const { count } = await tx.cashEntry.updateMany({ where: { uuid, pharmacyId, status: from }, data })
  if (count > 0) return
  if ((await tx.cashEntry.count({ where: { uuid, pharmacyId } })) === 0) throw new NotFoundException('CASH_ENTRY_NOT_FOUND')
  throw new BadRequestException('CASH_ENTRY_STATUS_CHANGED')
}

export const reviewEntry = async (
  uuid: string,
  pharmacyId: number,
  viewer: CashViewer,
  approve: boolean,
  reason?: string
): Promise<CashEntryResponse> => {
  await prisma.$transaction(async (tx) => {
    // Rejecting means "pay it back", which only fits an expense; wrong income is cancelled.
    if (!approve && (await tx.cashEntry.count({ where: { uuid, pharmacyId, type: CashEntryType.IN } })) > 0) {
      throw new BadRequestException('CASH_INCOME_NOT_REJECTABLE')
    }
    await changeStatus(tx, uuid, pharmacyId, CashEntryStatus.PENDING, {
      status: approve ? CashEntryStatus.APPROVED : CashEntryStatus.REJECTED,
      reviewedById: viewer.userId,
      reviewedAt: new Date(),
      reviewNote: reason ?? null,
    })
    await audit(tx, { action: approve ? 'cash.approve' : 'cash.reject', entityType: 'cash_entry', entityUuid: uuid, pharmacyId, metadata: { reason } })
  })
  await refreshCashAlerts(pharmacyId)
  return getEntry(uuid, viewer)
}

/** The rejected amount was paid back: it goes back into the account it left. */
export const repayEntry = async (uuid: string, pharmacyId: number, viewer: CashViewer): Promise<CashEntryResponse> => {
  await prisma.$transaction(async (tx) => {
    await changeStatus(tx, uuid, pharmacyId, CashEntryStatus.REJECTED, { status: CashEntryStatus.REPAID })
    const entry = await tx.cashEntry.findUniqueOrThrow({
      where: { uuid },
      select: { id: true, accountId: true, amount: true, counted: true, category: { select: { name: true } } },
    })
    await tx.cashEntry.create({
      data: {
        pharmacyId,
        accountId: entry.accountId,
        type: CashEntryType.IN,
        source: CashEntrySource.REPAYMENT,
        amount: entry.amount,
        occurredAt: new Date(),
        note: entry.category?.name ?? null,
        repaymentOfId: entry.id,
        createdById: viewer.userId,
      },
    })
    await audit(tx, { action: 'cash.repaid', entityType: 'cash_entry', entityUuid: uuid, entityLabel: entry.category?.name, pharmacyId, metadata: { amount: entry.amount.toString() } })
  })
  return getEntry(uuid, viewer)
}

export const voidEntry = async (uuid: string, pharmacyId: number, viewer: CashViewer, reason: string): Promise<CashEntryResponse> => {
  await prisma.$transaction(async (tx) => {
    const found = await tx.cashEntry.findFirst({ where: { uuid, pharmacyId }, select: { shiftId: true } })
    if (!found) throw new NotFoundException('CASH_ENTRY_NOT_FOUND')
    if (found.shiftId !== null) await lockShift(tx, found.shiftId)
    const entry = await tx.cashEntry.findUniqueOrThrow({
      where: { uuid },
      select: { source: true, status: true, createdById: true, transferUuid: true, amount: true, shift: { select: { uuid: true, shiftNumber: true, status: true } }, category: { select: { name: true } } },
    })
    if (entry.shift?.status === ShiftStatus.CLOSED) throw new BadRequestException('CASH_ENTRY_SHIFT_CLOSED')
    if (!isVoidable(entry, viewer)) throw new BadRequestException('CASH_ENTRY_NOT_VOIDABLE')
    // A transfer is undone on both sides.
    await tx.cashEntry.updateMany({
      where: { pharmacyId, status: entry.status, ...(entry.transferUuid ? { transferUuid: entry.transferUuid } : { uuid }) },
      data: { status: CashEntryStatus.VOID, voidedAt: new Date(), voidedById: viewer.userId, voidReason: reason },
    })
    await audit(tx, { action: 'cash.void', entityType: 'cash_entry', entityUuid: uuid, entityLabel: entry.category?.name, pharmacyId, metadata: { amount: entry.amount.toString(), reason } })
  })
  await refreshCashAlerts(pharmacyId)
  return getEntry(uuid, viewer)
}

// ── Figures ───────────────────────────────────────────

export const getSummary = async (pharmacyId: number, query: SummaryQueryInput): Promise<CashSummaryResponse> => {
  const accounts = await prisma.cashAccount.findMany({
    where: { pharmacyId, ...(query.accountUuid && { uuid: query.accountUuid }) },
    select: { id: true, openingBalance: true },
  })
  const { gte, lte } = await dateRange(query.dateFrom, query.dateTo)
  const inAccounts = { pharmacyId, accountId: { in: accounts.map((a) => a.id) } }
  const [before, rows] = await Promise.all([
    gte ? signedSums(prisma, { ...inAccounts, occurredAt: { lt: gte } }) : new Map<number, Decimal>(),
    prisma.cashEntry.groupBy({
      by: ['type', 'source', 'categoryId'],
      where: { ...COUNTED, ...inAccounts, occurredAt: { gte, lte } },
      _sum: { amount: true },
    }),
  ])
  const categories = await prisma.cashCategory.findMany({ where: { pharmacyId }, select: { id: true, name: true } })
  const nameOf = new Map(categories.map((c) => [c.id, c.name]))

  const openingBalance = accounts.reduce((sum, a) => sum.add(a.openingBalance).add(before.get(a.id) ?? ZERO), ZERO)
  const net = rows.reduce((sum, r) => (r.type === CashEntryType.IN ? sum.add(r._sum.amount ?? ZERO) : sum.sub(r._sum.amount ?? ZERO)), ZERO)
  // Moving money between two accounts is neither income nor expense, unless only one of them is shown.
  const shown = rows.filter((r) => query.accountUuid || r.source !== CashEntrySource.TRANSFER)
  const total = (type: CashEntryType): Decimal => shown.filter((r) => r.type === type).reduce((sum, r) => sum.add(r._sum.amount ?? ZERO), ZERO)
  return {
    openingBalance: num(openingBalance),
    totalIn: num(total(CashEntryType.IN)),
    totalOut: num(total(CashEntryType.OUT)),
    closingBalance: num(openingBalance.add(net)),
    breakdown: shown
      .map((r) => ({
        type: r.type,
        source: r.source,
        category: r.categoryId !== null ? (nameOf.get(r.categoryId) ?? null) : null,
        amount: num(r._sum.amount),
      }))
      .sort((a, b) => b.amount - a.amount),
  }
}

export const getPosition = async (pharmacyId: number): Promise<CashPositionResponse> => {
  const now = new Date()
  const [accounts, creditSales, oldDebts, payables, debts, stock] = await Promise.all([
    getAccounts(pharmacyId),
    prisma.sale.aggregate({
      where: {
        pharmacyId,
        deletedAt: null,
        status: SaleStatus.COMPLETED,
        saleType: SaleType.CREDIT,
        payment: { paymentStatus: { not: PaymentStatus.PAID } },
      },
      _sum: { grandTotal: true, paidAmount: true, adjustmentAmount: true },
    }),
    prisma.receivable.aggregate({
      where: { pharmacyId, deletedAt: null, paymentStatus: { not: PaymentStatus.PAID } },
      _sum: { amount: true, paidAmount: true, adjustmentAmount: true },
    }),
    prisma.invoice.aggregate({
      where: { pharmacyId, deletedAt: null, paymentStatus: { not: PaymentStatus.PAID } },
      _sum: { grandTotal: true, paidAmount: true, adjustmentAmount: true },
    }),
    prisma.payable.aggregate({
      where: { pharmacyId, deletedAt: null, paymentStatus: { not: PaymentStatus.PAID } },
      _sum: { amount: true, paidAmount: true, adjustmentAmount: true },
    }),
    // What each batch cost on its invoice, with the invoice's own discount and
    // PPN spread over its lines. The stock's base price when that is unknown.
    prisma.$queryRaw<{ sellable: Decimal | null; expired: Decimal | null }[]>`
      SELECT
        SUM(b.value) FILTER (WHERE b.expiry_date > ${now}) AS sellable,
        SUM(b.value) FILTER (WHERE b.expiry_date <= ${now}) AS expired
      FROM (
        SELECT sd.expiry_date,
          sd.quantity_pieces * CASE
            WHEN d.quantity_pieces > 0 AND d.total_amount > 0 AND i.total_amount > 0
              THEN d.total_amount / d.quantity_pieces * i.grand_total / i.total_amount
            ELSE s.base_price
          END AS value
        FROM inv_stock_details sd
        JOIN inv_stocks s ON s.id = sd.stock_id
        JOIN trx_invoice_details d ON d.id = sd.invoice_detail_id
        JOIN trx_invoices i ON i.id = d.invoice_id
        WHERE s.pharmacy_id = ${pharmacyId} AND sd.quantity_pieces > 0
      ) b
    `,
  ])
  const balanceOf = (kind: CashAccountKind): number => accounts.filter((a) => a.kind === kind).reduce((sum, a) => sum + a.balance, 0)
  const open = (total: Decimal | null, s: { paidAmount: Decimal | null; adjustmentAmount: Decimal | null }): number =>
    num((total ?? ZERO).sub(s.paidAmount ?? ZERO).sub(s.adjustmentAmount ?? ZERO))
  const rupiah = (d: Decimal | null | undefined): number => Math.round(num(d))
  return {
    cash: balanceOf(CashAccountKind.CASH),
    nonCash: balanceOf(CashAccountKind.NON_CASH),
    receivables: open(creditSales._sum.grandTotal, creditSales._sum) + open(oldDebts._sum.amount, oldDebts._sum),
    payables: open(payables._sum.grandTotal, payables._sum),
    debts: open(debts._sum.amount, debts._sum),
    stockValue: rupiah(stock[0]?.sellable),
    expiredStockValue: rupiah(stock[0]?.expired),
  }
}
