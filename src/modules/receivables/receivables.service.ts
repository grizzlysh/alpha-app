import { PaymentStatus, Prisma, ShiftStatus } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@config/db'
import { BadRequestException } from '@exceptions/BadRequestException'
import { ForbiddenException } from '@exceptions/ForbiddenException'
import { NotFoundException } from '@exceptions/NotFoundException'
import { PaginationMeta } from '@interfaces/common.interface'
import { CashViewer } from '@modules/cash/cash.interface'
import { lockShift } from '@modules/shifts/shifts.service'
import { audit } from '@utils/audit'
import { startOfToday, syncReceivablePaymentEntry } from '@utils/cashBook'
import { getShiftSettings, shiftForMoney } from '@utils/cashierShift'
import { auditSettlement, lockRow, outstandingOf, settlePayment, statusOf, withoutPayment } from '@utils/settlement'
import { ReceivableKind, ReceivableListResponse, ReceivableResponse } from './receivables.interface'
import {
  CreateReceivableInput,
  ReceivablePaymentInput,
  ReceivableQueryInput,
  UpdateReceivableInput,
} from './receivables.validation'

const num = (d: Decimal | null | undefined): number => (d ? parseFloat(d.toString()) : 0)
const money = (n: number): Decimal => new Decimal(n.toFixed(2))

// ── List: credit sales and old debts together ─────────

interface ListRow {
  kind: ReceivableKind
  uuid: string
  sale_number: string | null
  customer_name: string
  customer_phone: string | null
  amount: Decimal
  paid_amount: Decimal
  adjustment_amount: Decimal
  outstanding: Decimal
  debt_date: Date
  due_date: Date | null
  payment_status: PaymentStatus
  description: string | null
}

const SORT: Record<ReceivableQueryInput['sortBy'], Prisma.Sql> = {
  debtDate: Prisma.sql`debt_date`,
  dueDate: Prisma.sql`due_date`,
  name: Prisma.sql`LOWER(customer_name)`,
  outstanding: Prisma.sql`outstanding`,
}

export const getReceivables = async (
  pharmacyId: number,
  query: ReceivableQueryInput
): Promise<ReceivableListResponse & { meta: PaginationMeta }> => {
  const { search, status, kind, sortBy, sortOrder, page, limit } = query
  const debts = Prisma.sql`(
    SELECT 'SALE' AS kind, s.id, s.uuid, s.sale_number, c.name AS customer_name, c.phone AS customer_phone,
           s.grand_total AS amount, s.paid_amount, s.adjustment_amount,
           GREATEST(s.grand_total - s.paid_amount - s.adjustment_amount, 0) AS outstanding,
           s.sold_at AS debt_date, s.due_date, p.payment_status, s.description
    FROM trx_sales s
    JOIN trx_sale_payments p ON p.sale_id = s.id
    JOIN mst_customers c ON c.id = s.customer_id
    WHERE s.pharmacy_id = ${pharmacyId} AND s.deleted_at IS NULL AND s.status = 'COMPLETED' AND s.sale_type = 'CREDIT'
    UNION ALL
    SELECT 'OLD', r.id, r.uuid, NULL, c.name, c.phone,
           r.amount, r.paid_amount, r.adjustment_amount,
           GREATEST(r.amount - r.paid_amount - r.adjustment_amount, 0),
           r.debt_date, r.due_date, r.payment_status, r.description
    FROM trx_receivables r
    JOIN mst_customers c ON c.id = r.customer_id
    WHERE r.pharmacy_id = ${pharmacyId} AND r.deleted_at IS NULL
  ) d`
  const like = `%${(search ?? '').replace(/[\\%_]/g, '\\$&')}%`
  const where = Prisma.sql`WHERE ${status === 'PAID' ? Prisma.sql`payment_status = 'PAID'` : Prisma.sql`payment_status <> 'PAID'`}
    ${status === 'OVERDUE' ? Prisma.sql`AND due_date < ${await startOfToday()}` : Prisma.empty}
    ${kind ? Prisma.sql`AND kind = ${kind}` : Prisma.empty}
    ${search ? Prisma.sql`AND (customer_name ILIKE ${like} OR sale_number ILIKE ${like} OR description ILIKE ${like})` : Prisma.empty}`
  const direction = sortOrder === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`

  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<ListRow[]>`
      SELECT kind, uuid, sale_number, customer_name, customer_phone, amount, paid_amount, adjustment_amount, outstanding,
             debt_date, due_date, payment_status::text AS payment_status, description
      FROM ${debts} ${where}
      ORDER BY ${SORT[sortBy]} ${direction} NULLS LAST, kind, id
      LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
    prisma.$queryRaw<{ total: number; outstanding: Decimal | null }[]>`
      SELECT COUNT(*)::int AS total, SUM(outstanding) AS outstanding FROM ${debts} ${where}`,
  ])
  const total = totals[0]?.total ?? 0
  return {
    data: rows.map((r) => ({
      kind: r.kind,
      uuid: r.uuid,
      saleNumber: r.sale_number,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      amount: num(r.amount),
      paidAmount: num(r.paid_amount),
      adjustmentAmount: num(r.adjustment_amount),
      outstanding: num(r.outstanding),
      debtDate: r.debt_date,
      dueDate: r.due_date,
      paymentStatus: r.payment_status,
      description: r.description,
    })),
    totalOutstanding: num(totals[0]?.outstanding),
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  }
}

// ── Old debts ─────────────────────────────────────────

const receivableSelect = {
  id: true,
  uuid: true,
  amount: true,
  paidAmount: true,
  adjustmentAmount: true,
  paymentStatus: true,
  debtDate: true,
  dueDate: true,
  description: true,
  customer: { select: { uuid: true, name: true, phone: true } },
  createdByUser: { select: { name: true } },
  payments: {
    orderBy: { id: 'asc' as const },
    select: {
      uuid: true,
      amount: true,
      adjustment: true,
      adjustmentReason: true,
      paymentMethod: true,
      paymentDate: true,
      description: true,
      createdById: true,
      createdByUser: { select: { name: true } },
      shift: { select: { status: true } },
    },
  },
} satisfies Prisma.ReceivableSelect

type Row = Prisma.ReceivableGetPayload<{ select: typeof receivableSelect }>

const billOf = (r: { amount: Decimal; paidAmount: Decimal; adjustmentAmount: Decimal }) => ({
  total: r.amount,
  paid: r.paidAmount,
  adjustment: r.adjustmentAmount,
})

const format = (r: Row, viewer: CashViewer): ReceivableResponse => ({
  kind: 'OLD',
  uuid: r.uuid,
  saleNumber: null,
  customerName: r.customer.name,
  customerPhone: r.customer.phone,
  customer: { uuid: r.customer.uuid, name: r.customer.name },
  amount: num(r.amount),
  paidAmount: num(r.paidAmount),
  adjustmentAmount: num(r.adjustmentAmount),
  outstanding: num(outstandingOf(billOf(r))),
  debtDate: r.debtDate,
  dueDate: r.dueDate,
  paymentStatus: r.paymentStatus,
  description: r.description,
  createdBy: r.createdByUser?.name ?? null,
  payments: r.payments.map((p) => ({
    uuid: p.uuid,
    amount: num(p.amount),
    adjustment: num(p.adjustment),
    adjustmentReason: p.adjustmentReason,
    paymentMethod: p.paymentMethod,
    paymentDate: p.paymentDate,
    description: p.description,
    createdBy: p.createdByUser?.name ?? null,
    canDelete: p.shift?.status !== ShiftStatus.CLOSED && (viewer.canManage || p.createdById === viewer.userId),
  })),
})

const find = async (db: Prisma.TransactionClient | typeof prisma, uuid: string, pharmacyId: number): Promise<Row> => {
  const row = await db.receivable.findFirst({ where: { uuid, pharmacyId, deletedAt: null }, select: receivableSelect })
  if (!row) throw new NotFoundException('RECEIVABLE_NOT_FOUND')
  return row
}

/** Finds the debt and holds it until the transaction ends, so its balance can't change underneath. */
const findLocked = async (tx: Prisma.TransactionClient, uuid: string, pharmacyId: number): Promise<Row> => {
  const { id } = await find(tx, uuid, pharmacyId)
  await lockRow(tx, 'trx_receivables', id)
  return find(tx, uuid, pharmacyId)
}

export const getReceivable = async (uuid: string, pharmacyId: number, viewer: CashViewer): Promise<ReceivableResponse> =>
  format(await find(prisma, uuid, pharmacyId), viewer)

const checkDates = (debtDate: Date, dueDate: Date | null): void => {
  if (dueDate && dueDate < debtDate) throw new BadRequestException('RECEIVABLE_DUE_BEFORE_DEBT')
}

export const createReceivable = async (
  pharmacyId: number,
  viewer: CashViewer,
  data: CreateReceivableInput
): Promise<ReceivableResponse> => {
  const debtDate = new Date(data.debtDate)
  const dueDate = data.dueDate ? new Date(data.dueDate) : null
  checkDates(debtDate, dueDate)
  const uuid = await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findFirst({
      where: { uuid: data.customerUuid, pharmacyId, deletedAt: null, isWalkIn: false },
      select: { id: true, name: true },
    })
    if (!customer) throw new BadRequestException('RECEIVABLE_CUSTOMER_REQUIRED')
    const created = await tx.receivable.create({
      data: {
        pharmacyId,
        customerId: customer.id,
        amount: money(data.amount),
        debtDate,
        dueDate,
        description: data.description || null,
        createdById: viewer.userId,
      },
      select: { uuid: true },
    })
    await audit(tx, { action: 'receivables.create', entityType: 'receivable', entityUuid: created.uuid, entityLabel: customer.name, pharmacyId, metadata: { amount: String(data.amount) } })
    return created.uuid
  })
  return getReceivable(uuid, pharmacyId, viewer)
}

export const updateReceivable = async (
  uuid: string,
  pharmacyId: number,
  viewer: CashViewer,
  data: UpdateReceivableInput
): Promise<ReceivableResponse> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    const amount = data.amount !== undefined ? money(data.amount) : row.amount
    // The payments were made against the old amount.
    if (!amount.eq(row.amount) && row.payments.length > 0) throw new BadRequestException('RECEIVABLE_HAS_PAYMENTS')
    const debtDate = data.debtDate ? new Date(data.debtDate) : row.debtDate
    const dueDate = data.dueDate === undefined ? row.dueDate : data.dueDate === null ? null : new Date(data.dueDate)
    checkDates(debtDate, dueDate)
    await tx.receivable.update({
      where: { id: row.id },
      data: {
        amount,
        debtDate,
        dueDate,
        ...(data.description !== undefined && { description: data.description || null }),
        paymentStatus: statusOf({ ...billOf(row), total: amount }),
      },
    })
    if (!amount.eq(row.amount)) {
      await audit(tx, { action: 'receivables.update', entityType: 'receivable', entityUuid: uuid, entityLabel: row.customer.name, pharmacyId, changes: { amount: { from: row.amount.toString(), to: amount.toString() } } })
    }
  })
  return getReceivable(uuid, pharmacyId, viewer)
}

export const deleteReceivable = async (uuid: string, pharmacyId: number): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    if (row.payments.length > 0) throw new BadRequestException('RECEIVABLE_HAS_PAYMENTS')
    await tx.receivable.update({ where: { id: row.id }, data: { deletedAt: new Date() } })
    await audit(tx, { action: 'receivables.delete', entityType: 'receivable', entityUuid: uuid, entityLabel: row.customer.name, pharmacyId, metadata: { amount: row.amount.toString() } })
  })
}

export const addPayment = async (
  uuid: string,
  pharmacyId: number,
  viewer: CashViewer,
  data: ReceivablePaymentInput
): Promise<ReceivableResponse> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    const settled = await settlePayment(tx, {
      pharmacyId,
      bill: billOf(row),
      amount: data.amount,
      settleAs: data.settleAs,
      limitShort: !viewer.canManage,
    })
    const shiftId = await shiftForMoney(tx, pharmacyId, viewer.userId, (await getShiftSettings(pharmacyId, tx)).enabled)
    if (shiftId !== null) await lockShift(tx, shiftId)
    const payment = await tx.receivablePayment.create({
      data: {
        receivableId: row.id,
        amount: money(data.amount),
        adjustment: settled.adjustment,
        adjustmentReason: settled.adjustmentReason,
        paymentMethod: data.paymentMethod,
        paymentDate: new Date(data.paymentDate),
        description: data.description || null,
        shiftId,
        createdById: viewer.userId,
      },
      select: { id: true },
    })
    await syncReceivablePaymentEntry(tx, payment.id)
    await tx.receivable.update({
      where: { id: row.id },
      data: { paidAmount: settled.paid, adjustmentAmount: settled.adjustmentTotal, paymentStatus: settled.status },
    })
    await auditSettlement(tx, { pharmacyId, entityType: 'receivable', entityUuid: uuid, entityLabel: row.customer.name, amount: data.amount, settled })
  })
  return getReceivable(uuid, pharmacyId, viewer)
}

export const deletePayment = async (
  uuid: string,
  paymentUuid: string,
  pharmacyId: number,
  viewer: CashViewer
): Promise<ReceivableResponse> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    const payment = await tx.receivablePayment.findFirst({
      where: { uuid: paymentUuid, receivableId: row.id },
      select: { id: true, amount: true, adjustment: true, createdById: true, shiftId: true },
    })
    if (!payment) throw new NotFoundException('RECEIVABLE_PAYMENT_NOT_FOUND')
    if (!viewer.canManage && payment.createdById !== viewer.userId) throw new ForbiddenException('RECEIVABLE_PAYMENT_NOT_YOURS')
    if (payment.shiftId !== null) {
      await lockShift(tx, payment.shiftId)
      const shift = await tx.cashierShift.findUniqueOrThrow({ where: { id: payment.shiftId }, select: { status: true } })
      if (shift.status === ShiftStatus.CLOSED) throw new BadRequestException('SHIFT_CLOSED_PAYMENT_LOCKED')
    }
    const next = withoutPayment(billOf(row), payment)
    // The cash entry goes with it.
    await tx.receivablePayment.delete({ where: { id: payment.id } })
    await tx.receivable.update({
      where: { id: row.id },
      data: { paidAmount: next.paid, adjustmentAmount: next.adjustment, paymentStatus: next.status },
    })
    await audit(tx, { action: 'receivables.payment_delete', entityType: 'receivable', entityUuid: uuid, entityLabel: row.customer.name, pharmacyId, metadata: { amount: payment.amount.toString() } })
  })
  return getReceivable(uuid, pharmacyId, viewer)
}
