import { PaymentStatus, Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@config/db'
import { BadRequestException } from '@exceptions/BadRequestException'
import { NotFoundException } from '@exceptions/NotFoundException'
import { PaginationMeta } from '@interfaces/common.interface'
import { audit } from '@utils/audit'
import { startOfToday, syncLoanEntry, syncPayablePaymentEntry } from '@utils/cashBook'
import { auditSettlement, lockRow, outstandingOf, settlePayment, statusOf, withoutPayment } from '@utils/settlement'
import { PayableKind, PayableListResponse, PayableResponse } from './payables.interface'
import { CreatePayableInput, PayablePaymentInput, PayableQueryInput, UpdatePayableInput } from './payables.validation'

const num = (d: Decimal | null | undefined): number => (d ? parseFloat(d.toString()) : 0)
const money = (n: number): Decimal => new Decimal(n.toFixed(2))

// ── List: supplier invoices and other debts together ──

interface ListRow {
  kind: PayableKind
  uuid: string
  invoice_number: string | null
  name: string
  amount: Decimal
  paid_amount: Decimal
  adjustment_amount: Decimal
  outstanding: Decimal
  debt_date: Date
  due_date: Date | null
  payment_status: PaymentStatus
  description: string | null
}

const SORT: Record<PayableQueryInput['sortBy'], Prisma.Sql> = {
  debtDate: Prisma.sql`debt_date`,
  dueDate: Prisma.sql`due_date`,
  name: Prisma.sql`LOWER(name)`,
  outstanding: Prisma.sql`outstanding`,
}

export const getPayables = async (
  pharmacyId: number,
  query: PayableQueryInput
): Promise<PayableListResponse & { meta: PaginationMeta }> => {
  const { search, status, kind, sortBy, sortOrder, page, limit } = query
  const debts = Prisma.sql`(
    SELECT 'INVOICE' AS kind, i.id, i.uuid, i.invoice_number, d.name,
           i.grand_total AS amount, i.paid_amount, i.adjustment_amount,
           GREATEST(i.grand_total - i.paid_amount - i.adjustment_amount, 0) AS outstanding,
           i.invoice_date AS debt_date, i.due_date, i.payment_status, i.description
    FROM trx_invoices i
    JOIN mst_distributors d ON d.id = i.distributor_id
    WHERE i.pharmacy_id = ${pharmacyId} AND i.deleted_at IS NULL
    UNION ALL
    SELECT 'DEBT', p.id, p.uuid, NULL, p.lender,
           p.amount, p.paid_amount, p.adjustment_amount,
           GREATEST(p.amount - p.paid_amount - p.adjustment_amount, 0),
           p.debt_date, p.due_date, p.payment_status, p.description
    FROM trx_payables p
    WHERE p.pharmacy_id = ${pharmacyId} AND p.deleted_at IS NULL
  ) x`
  const like = `%${(search ?? '').replace(/[\\%_]/g, '\\$&')}%`
  const where = Prisma.sql`WHERE ${status === 'PAID' ? Prisma.sql`payment_status = 'PAID'` : Prisma.sql`payment_status <> 'PAID'`}
    ${status === 'OVERDUE' ? Prisma.sql`AND due_date < ${await startOfToday()}` : Prisma.empty}
    ${kind ? Prisma.sql`AND kind = ${kind}` : Prisma.empty}
    ${search ? Prisma.sql`AND (name ILIKE ${like} OR invoice_number ILIKE ${like} OR description ILIKE ${like})` : Prisma.empty}`
  const direction = sortOrder === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`

  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<ListRow[]>`
      SELECT kind, uuid, invoice_number, name, amount, paid_amount, adjustment_amount, outstanding,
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
      invoiceNumber: r.invoice_number,
      name: r.name,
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

// ── Debts that are not invoices ───────────────────────

const payableSelect = {
  id: true,
  uuid: true,
  lender: true,
  amount: true,
  paidAmount: true,
  adjustmentAmount: true,
  paymentStatus: true,
  debtDate: true,
  dueDate: true,
  description: true,
  createdByUser: { select: { name: true } },
  receivedEntry: { select: { id: true, amount: true, account: { select: { name: true } } } },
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
      createdByUser: { select: { name: true } },
    },
  },
} satisfies Prisma.PayableSelect

type Row = Prisma.PayableGetPayload<{ select: typeof payableSelect }>

const billOf = (r: { amount: Decimal; paidAmount: Decimal; adjustmentAmount: Decimal }) => ({
  total: r.amount,
  paid: r.paidAmount,
  adjustment: r.adjustmentAmount,
})

const format = (r: Row): PayableResponse => ({
  kind: 'DEBT',
  uuid: r.uuid,
  invoiceNumber: null,
  name: r.lender,
  amount: num(r.amount),
  paidAmount: num(r.paidAmount),
  adjustmentAmount: num(r.adjustmentAmount),
  outstanding: num(outstandingOf(billOf(r))),
  debtDate: r.debtDate,
  dueDate: r.dueDate,
  paymentStatus: r.paymentStatus,
  description: r.description,
  received: r.receivedEntry && { amount: num(r.receivedEntry.amount), account: r.receivedEntry.account.name },
  createdBy: r.createdByUser?.name ?? null,
  payments: r.payments.map(({ createdByUser, ...p }) => ({
    ...p,
    amount: num(p.amount),
    adjustment: num(p.adjustment),
    createdBy: createdByUser?.name ?? null,
  })),
})

const find = async (db: Prisma.TransactionClient | typeof prisma, uuid: string, pharmacyId: number): Promise<Row> => {
  const row = await db.payable.findFirst({ where: { uuid, pharmacyId, deletedAt: null }, select: payableSelect })
  if (!row) throw new NotFoundException('PAYABLE_NOT_FOUND')
  return row
}

/** Finds the debt and holds it until the transaction ends, so its balance can't change underneath. */
const findLocked = async (tx: Prisma.TransactionClient, uuid: string, pharmacyId: number): Promise<Row> => {
  const { id } = await find(tx, uuid, pharmacyId)
  await lockRow(tx, 'trx_payables', id)
  return find(tx, uuid, pharmacyId)
}

export const getPayable = async (uuid: string, pharmacyId: number): Promise<PayableResponse> => format(await find(prisma, uuid, pharmacyId))

const check = (debt: { amount: Decimal; received?: Decimal; debtDate: Date; dueDate: Date | null }): void => {
  if (debt.dueDate && debt.dueDate < debt.debtDate) throw new BadRequestException('PAYABLE_DUE_BEFORE_DEBT')
  if (debt.received?.gt(debt.amount)) throw new BadRequestException('PAYABLE_RECEIVED_TOO_MUCH')
}

export const createPayable = async (pharmacyId: number, userId: number, data: CreatePayableInput): Promise<PayableResponse> => {
  const amount = money(data.amount)
  const received = data.received && { ...data.received, amount: money(data.received.amount) }
  const debtDate = new Date(data.debtDate)
  const dueDate = data.dueDate ? new Date(data.dueDate) : null
  check({ amount, received: received?.amount, debtDate, dueDate })
  const uuid = await prisma.$transaction(async (tx) => {
    const created = await tx.payable.create({
      data: { pharmacyId, lender: data.lender, amount, debtDate, dueDate, description: data.description || null, createdById: userId },
      select: { id: true, uuid: true },
    })
    if (received) await syncLoanEntry(tx, created.id, received)
    await audit(tx, {
      action: 'payables.create',
      entityType: 'payable',
      entityUuid: created.uuid,
      entityLabel: data.lender,
      pharmacyId,
      metadata: { amount: amount.toString(), ...(received && { received: received.amount.toString() }) },
    })
    return created.uuid
  })
  return getPayable(uuid, pharmacyId)
}

export const updatePayable = async (uuid: string, pharmacyId: number, data: UpdatePayableInput): Promise<PayableResponse> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    const amount = data.amount !== undefined ? money(data.amount) : row.amount
    const lender = data.lender ?? row.lender
    // The payments were made against the old amount.
    if (!amount.eq(row.amount) && row.payments.length > 0) throw new BadRequestException('PAYABLE_HAS_PAYMENTS')
    const debtDate = data.debtDate ? new Date(data.debtDate) : row.debtDate
    const dueDate = data.dueDate === undefined ? row.dueDate : data.dueDate === null ? null : new Date(data.dueDate)
    check({ amount, received: row.receivedEntry?.amount, debtDate, dueDate })
    await tx.payable.update({
      where: { id: row.id },
      data: {
        lender,
        amount,
        debtDate,
        dueDate,
        ...(data.description !== undefined && { description: data.description || null }),
        paymentStatus: statusOf({ ...billOf(row), total: amount }),
      },
    })
    // The money received moves to the new date.
    if (debtDate.getTime() !== row.debtDate.getTime()) await syncLoanEntry(tx, row.id)
    const changes = {
      ...(!amount.eq(row.amount) && { amount: { from: row.amount.toString(), to: amount.toString() } }),
      ...(lender !== row.lender && { lender: { from: row.lender, to: lender } }),
    }
    if (Object.keys(changes).length > 0) {
      await audit(tx, { action: 'payables.update', entityType: 'payable', entityUuid: uuid, entityLabel: lender, pharmacyId, changes })
    }
  })
  return getPayable(uuid, pharmacyId)
}

/** Only for a debt entered by mistake: the money received goes out of the cash book again. */
export const deletePayable = async (uuid: string, pharmacyId: number): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    if (row.payments.length > 0) throw new BadRequestException('PAYABLE_HAS_PAYMENTS')
    if (row.receivedEntry) await tx.cashEntry.delete({ where: { id: row.receivedEntry.id } })
    await tx.payable.update({ where: { id: row.id }, data: { deletedAt: new Date() } })
    await audit(tx, {
      action: 'payables.delete',
      entityType: 'payable',
      entityUuid: uuid,
      entityLabel: row.lender,
      pharmacyId,
      metadata: { amount: row.amount.toString(), ...(row.receivedEntry && { received: row.receivedEntry.amount.toString() }) },
    })
  })
}

export const addPayment = async (uuid: string, pharmacyId: number, userId: number, data: PayablePaymentInput): Promise<PayableResponse> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    const settled = await settlePayment(tx, {
      pharmacyId,
      bill: billOf(row),
      amount: data.amount,
      settleAs: data.settleAs,
      limitShort: false,
      overNote: { text: data.description },
    })
    const payment = await tx.payablePayment.create({
      data: {
        payableId: row.id,
        amount: money(data.amount),
        adjustment: settled.adjustment,
        adjustmentReason: settled.adjustmentReason,
        paymentMethod: data.paymentMethod,
        paymentDate: new Date(data.paymentDate),
        description: data.description || null,
        createdById: userId,
      },
      select: { id: true },
    })
    await syncPayablePaymentEntry(tx, payment.id, data.accountUuid)
    await tx.payable.update({
      where: { id: row.id },
      data: { paidAmount: settled.paid, adjustmentAmount: settled.adjustmentTotal, paymentStatus: settled.status },
    })
    await auditSettlement(tx, { pharmacyId, entityType: 'payable', entityUuid: uuid, entityLabel: row.lender, amount: data.amount, settled, note: data.description })
  })
  return getPayable(uuid, pharmacyId)
}

export const deletePayment = async (uuid: string, paymentUuid: string, pharmacyId: number): Promise<PayableResponse> => {
  await prisma.$transaction(async (tx) => {
    const row = await findLocked(tx, uuid, pharmacyId)
    const payment = await tx.payablePayment.findFirst({
      where: { uuid: paymentUuid, payableId: row.id },
      select: { id: true, amount: true, adjustment: true },
    })
    if (!payment) throw new NotFoundException('PAYABLE_PAYMENT_NOT_FOUND')
    const next = withoutPayment(billOf(row), payment)
    // The cash entry goes with it.
    await tx.payablePayment.delete({ where: { id: payment.id } })
    await tx.payable.update({
      where: { id: row.id },
      data: { paidAmount: next.paid, adjustmentAmount: next.adjustment, paymentStatus: next.status },
    })
    await audit(tx, { action: 'payables.payment_delete', entityType: 'payable', entityUuid: uuid, entityLabel: row.lender, pharmacyId, metadata: { amount: payment.amount.toString() } })
  })
  return getPayable(uuid, pharmacyId)
}
