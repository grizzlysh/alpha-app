import { beforeAll, describe, expect, it } from 'vitest'
import { DateTime } from 'luxon'
import { NEW_PASSWORD, PharmacyFixture, addStaff, api, as, createPharmacy, enter, futureDate, uid } from './helpers'

// Settling a bill for a slightly different amount, debts from before the app,
// and the money format settings.
let f: PharmacyFixture
let cashier: string
let medicineUuid: string
let distributorUuid: string
let signerUuid: string
let customerUuid: string
let batchUuid: string

const today = (): string => DateTime.now().setZone('Asia/Jakarta').toISODate()!
const daysAgo = (days: number): string => DateTime.now().setZone('Asia/Jakarta').minus({ days }).toISODate()!
const balance = async (name: string): Promise<number> =>
  (await as(f.owner).get('/api/cash/accounts')).body.data.find((a: { name: string }) => a.name === name).balance
const position = async () => (await as(f.owner).get('/api/cash/position')).body.data
const param = async (key: string) =>
  (await as(f.owner).get(`/api/business-parameters?search=${key}`)).body.data.find((p: { key: string }) => p.key === key)
const setParam = async (key: string, value: string) => as(f.owner).put(`/api/business-parameters/${(await param(key)).uuid}`, { value })

const newInvoice = async (price: number): Promise<string> => {
  const res = await as(f.owner).post('/api/invoices', {
    distributorUuid, signedByUuid: signerUuid, invoiceNumber: `INV-${uid()}`,
    invoiceDate: today(), receiveDate: today(), dueDate: today(), discountPercentage: 0, ppnPercentage: 0,
    details: [{ medicineUuid, batchNumber: `B-${uid()}`, expiryDate: futureDate(1), quantityBox: 1, quantityPerBox: 1, quantityPieces: 1, price, discountPercentage: 0 }],
  })
  expect(res.status).toBe(201)
  return res.body.data.uuid
}
const payInvoice = (uuid: string, amount: number, settleAs?: string) =>
  as(f.owner).post(`/api/invoices/${uuid}/payment`, { amount, settleAs, paymentMethod: 'CASH', paymentDate: today() })
const newDebt = async (amount: number, extra: object = {}): Promise<string> => {
  const res = await as(f.owner).post('/api/receivables', { customerUuid, amount, debtDate: daysAgo(60), ...extra })
  expect(res.status).toBe(201)
  return res.body.data.uuid
}
const payDebt = (token: string, uuid: string, amount: number, extra: object = {}) =>
  as(token).post(`/api/receivables/${uuid}/payments`, { amount, paymentMethod: 'CASH', paymentDate: today(), ...extra })

beforeAll(async () => {
  f = await createPharmacy()
  await addStaff(f, 'HEAD_PHARMACIST')
  signerUuid = (await addStaff(f, 'PHARMACIST')).uuid
  cashier = await enter((await addStaff(f, 'CASHIER')).email, NEW_PASSWORD, f.pharmacyUuid)
  await as(f.owner).post('/api/catalog/import', {
    medicines: [{ name: 'Obat Bulat', unit: 'Strip', shape: 'Tablet', type: 'Obat Bebas', class: 'Analgesik', ingredients: ['paracetamol 500 mg'] }],
  })
  distributorUuid = (await as(f.owner).post('/api/distributors', { name: 'PT Bulat', phone: '021556' })).body.data.uuid
  const rows = [{ medicine: 'Obat Bulat', batchNumber: 'BLT-1', expiryDate: futureDate(1), quantityPieces: 100, purchasePrice: 20000, sellingPrice: 50000, distributor: 'PT Bulat' }]
  expect((await as(f.owner).post('/api/data-transfer/opening-stock', { signedByUuid: signerUuid, rows })).body.data.created).toBe(1)
  medicineUuid = (await as(f.owner).get('/api/medicines?search=Obat Bulat')).body.data[0].uuid
  batchUuid = (await as(f.owner).get(`/api/stock/details?medicineUuid=${medicineUuid}`)).body.data[0].uuid
  customerUuid = (await as(f.owner).post('/api/customers', { customerType: 'PATIENT', name: `Pasien ${uid()}` })).body.data.uuid
})

describe('supplier invoices', () => {
  it('200.313 paid with 200.000: settled as rounding, the cash book holds the real money', async () => {
    const [cash, before] = [await balance('Brankas'), await position()]
    const uuid = await newInvoice(200_313)
    const res = await payInvoice(uuid, 200_000, 'ROUNDING')
    expect(res.status).toBeLessThan(300)
    expect(res.body.data).toMatchObject({
      grandTotal: 200_313, paidAmount: 200_000, adjustmentAmount: 313, paymentStatus: 'PAID',
      payment: { history: [{ amount: 200_000, adjustment: 313, adjustmentReason: 'ROUNDING' }] },
    })
    expect(await balance('Brankas')).toBe(cash - 200_000)
    expect((await position()).payables).toBe(before.payables)
    expect((await payInvoice(uuid, 313)).body.code).toBe('PAYMENT_ALREADY_SETTLED')

    // Deleting the payment takes the rounding and the "paid" with it.
    const h = res.body.data.payment.history[0].uuid
    expect((await as(f.owner).delete(`/api/invoices/${uuid}/payment/history/${h}`)).body.data).toMatchObject({ paidAmount: 0, adjustmentAmount: 0, paymentStatus: 'UNPAID' })
    expect((await position()).payables).toBe(before.payables + 200_313)
    expect(await balance('Brankas')).toBe(cash)
  })

  it('without the tick a short payment stays a debt, which can be let go later without paying', async () => {
    const uuid = await newInvoice(300_500)
    expect((await payInvoice(uuid, 300_000)).body.data).toMatchObject({ adjustmentAmount: 0, paymentStatus: 'PARTIAL' })
    const cash = await balance('Brankas')
    expect((await payInvoice(uuid, 0)).body.code).toBe('PAYMENT_AMOUNT_REQUIRED')
    expect((await payInvoice(uuid, 0, 'ROUNDING')).body.data).toMatchObject({ paidAmount: 300_000, adjustmentAmount: 500, paymentStatus: 'PAID' })
    expect(await balance('Brankas')).toBe(cash)
  })

  it('a discount may be any size; paying too much only as rounding, up to the limit', async () => {
    const uuid = await newInvoice(500_000)
    expect((await payInvoice(uuid, 510_000)).body.code).toBe('PAYMENT_EXCEEDS_BILL')
    expect((await payInvoice(uuid, 510_001, 'ROUNDING')).body.code).toBe('PAYMENT_OVER_LIMIT')
    expect((await payInvoice(uuid, 420_000, 'DISCOUNT')).body.data).toMatchObject({ adjustmentAmount: 80_000, paymentStatus: 'PAID' })

    const over = await payInvoice(await newInvoice(200_313), 200_500, 'DISCOUNT')
    expect(over.body.data).toMatchObject({ paidAmount: 200_500, adjustmentAmount: -187, paymentStatus: 'PAID', payment: { history: [{ adjustmentReason: 'ROUNDING' }] } })
  })

  it('deleting an earlier payment leaves exactly that payment to pay again', async () => {
    const before = (await position()).payables
    const uuid = await newInvoice(200_313)
    const first = (await payInvoice(uuid, 100_000)).body.data.payment.history[0].uuid
    await payInvoice(uuid, 100_500, 'ROUNDING')
    expect((await as(f.owner).delete(`/api/invoices/${uuid}/payment/history/${first}`)).body.data).toMatchObject({ paidAmount: 100_500, adjustmentAmount: -187, paymentStatus: 'PARTIAL' })
    expect((await position()).payables).toBe(before + 100_000)
    expect((await payInvoice(uuid, 100_000)).body.data).toMatchObject({ paymentStatus: 'PAID' })
  })

  it('two payments at the same moment cannot both take the last of the debt', async () => {
    const uuid = await newInvoice(100_000)
    const results = await Promise.all([payInvoice(uuid, 100_000), payInvoice(uuid, 100_000)])
    expect(results.filter((r) => r.status < 300)).toHaveLength(1)
  })

  it('the purchase report shows the difference apart from what is unpaid', async () => {
    const { summary } = (await as(f.owner).get('/api/reports/purchases/summary')).body.data
    expect(summary.totalAmount).toBe(summary.paidAmount + summary.adjustmentAmount + summary.unpaidAmount)
  })
})

describe('patient debts', () => {
  const creditSale = async () =>
    (await as(cashier).post('/api/sales', { saleType: 'CREDIT', customerUuid, details: [{ stockDetailUuid: batchUuid, quantityPieces: 2 }] })).body.data

  it('a cashier may round up to the limit, a manager may let go of more', async () => {
    const sale = await creditSale()
    const pay = (token: string, paidAmount: number) =>
      as(token).post(`/api/sales/${sale.uuid}/payment`, { paidAmount, settleAs: 'ROUNDING', paymentMethod: 'CASH', paymentDate: today() })
    expect((await pay(cashier, sale.grandTotal - 10_001)).body.code).toBe('PAYMENT_SHORT_LIMIT')
    expect((await pay(f.owner, sale.grandTotal - 10_001)).body.data).toMatchObject({ adjustmentAmount: 10_001, payment: { paymentStatus: 'PAID' } })

    const other = await creditSale()
    const rounded = await as(cashier).post(`/api/sales/${other.uuid}/payment`, { paidAmount: other.grandTotal - 1000, settleAs: 'ROUNDING', paymentMethod: 'CASH', paymentDate: today() })
    expect(rounded.body.data.payment).toMatchObject({ paymentStatus: 'PAID', adjustmentAmount: 1000 })
    expect((await position()).receivables).toBe(0)

    // A refund pays back what was really received.
    const cash = await balance('Brankas')
    const refunded = await as(f.owner).patch(`/api/sales/${other.uuid}/refund`, { description: 'Salah obat' })
    expect(refunded.body.data).toMatchObject({ paidAmount: 0, adjustmentAmount: 0 })
    expect(await balance('Brankas')).toBe(cash - (other.grandTotal - 1000))
  })

  it('an old debt counts as a receivable, not as revenue or stock', async () => {
    const [before, sales, stock] = [await position(), (await as(f.owner).get('/api/reports/sales/summary')).body.data.summary, (await as(f.owner).get('/api/stock')).body.data[0].totalPieces]
    const uuid = await newDebt(150_000, { dueDate: daysAgo(5), description: 'Buku lama' })
    expect((await position()).receivables).toBe(before.receivables + 150_000)
    expect((await as(f.owner).get('/api/reports/sales/summary')).body.data.summary).toEqual(sales)
    expect((await as(f.owner).get('/api/stock')).body.data[0].totalPieces).toBe(stock)

    const cash = await balance('Brankas')
    const part = await payDebt(cashier, uuid, 50_000)
    expect(part.body.data).toMatchObject({ outstanding: 100_000, paymentStatus: 'PARTIAL', payments: [{ amount: 50_000, canDelete: true }] })
    expect(await balance('Brankas')).toBe(cash + 50_000)
    expect((await payDebt(cashier, uuid, 80_000, { settleAs: 'DISCOUNT' })).body.code).toBe('PAYMENT_SHORT_LIMIT')
    expect((await payDebt(cashier, uuid, 95_000, { settleAs: 'ROUNDING' })).body.data).toMatchObject({ outstanding: 0, paymentStatus: 'PAID', adjustmentAmount: 5000 })
    expect((await position()).receivables).toBe(before.receivables)
    const entries = (await as(f.owner).get('/api/cash/entries?source=DEBT_PAYMENT')).body.data
    expect(entries[0]).toMatchObject({ amount: 95_000, type: 'IN', canVoid: false })
    expect(entries[0].reference).toBeTruthy()
  })

  it('lists credit sales and old debts together, and searches and sorts them', async () => {
    const sale = await creditSale()
    const uuid = await newDebt(70_000, { dueDate: daysAgo(1), description: '100% lama' })
    const list = async (q: string, token = cashier) => (await as(token).get(`/api/receivables?${q}`)).body.data
    const open = await list('sortBy=outstanding&sortOrder=desc')
    expect(open.data.map((r: { uuid: string }) => r.uuid)).toEqual(expect.arrayContaining([sale.uuid, uuid]))
    expect(open.totalOutstanding).toBe((await position()).receivables)
    expect((await list('status=OVERDUE')).data.map((r: { uuid: string }) => r.uuid)).toEqual([uuid])
    expect((await list('search=100%25')).data.map((r: { uuid: string }) => r.uuid)).toEqual([uuid])
    expect((await list('limit=1&page=2')).data).toHaveLength(1)
    expect((await list('status=PAID')).data.every((r: { paymentStatus: string }) => r.paymentStatus === 'PAID')).toBe(true)
  })

  it('only managers enter, change or remove an old debt, and not once it has payments', async () => {
    expect((await as(cashier).post('/api/receivables', { customerUuid, amount: 1000, debtDate: today() })).status).toBe(403)
    const bad = await as(f.owner).post('/api/receivables', { customerUuid, amount: 1000, debtDate: today(), dueDate: daysAgo(1) })
    expect(bad.body.code).toBe('RECEIVABLE_DUE_BEFORE_DEBT')

    const uuid = await newDebt(40_000)
    expect((await as(f.owner).put(`/api/receivables/${uuid}`, { amount: 45_000 })).body.data.outstanding).toBe(45_000)
    const paid = await payDebt(cashier, uuid, 5_000)
    expect((await as(f.owner).put(`/api/receivables/${uuid}`, { amount: 50_000 })).body.code).toBe('RECEIVABLE_HAS_PAYMENTS')
    expect((await as(f.owner).put(`/api/receivables/${uuid}`, { description: 'Janji akhir bulan' })).status).toBe(200)
    expect((await as(f.owner).delete(`/api/receivables/${uuid}`)).body.code).toBe('RECEIVABLE_HAS_PAYMENTS')
    expect((await as(f.owner).delete(`/api/customers/${customerUuid}`)).body.code).toBe('CUSTOMER_HAS_RECEIVABLES')

    const cash = await balance('Brankas')
    expect((await as(cashier).delete(`/api/receivables/${uuid}/payments/${paid.body.data.payments[0].uuid}`)).body.data.outstanding).toBe(45_000)
    expect(await balance('Brankas')).toBe(cash - 5_000)
    expect((await as(f.owner).delete(`/api/receivables/${uuid}`)).status).toBe(200)
    expect((await as(f.owner).get(`/api/receivables/${uuid}`)).status).toBe(404)
  })

  it('another pharmacy sees nothing of it', async () => {
    const uuid = await newDebt(10_000)
    const other = await createPharmacy()
    expect((await as(other.owner).get(`/api/receivables/${uuid}`)).status).toBe(404)
    expect((await payDebt(other.owner, uuid, 1000)).status).toBe(404)
    expect((await as(other.owner).get('/api/receivables')).body.data.data).toEqual([])
  })

  it('with shifts on, a payment lands in the cashier\'s till and is locked once the shift closes', async () => {
    expect((await setParam('CASHIER_SHIFT_ENABLED', 'true')).status).toBe(200)
    const uuid = await newDebt(30_000)
    expect((await payDebt(cashier, uuid, 10_000)).body.code).toBe('SHIFT_NOT_OPEN')
    const shift = (await as(cashier).post('/api/shifts', { openingCash: 100_000 })).body.data
    const paid = (await payDebt(cashier, uuid, 10_000)).body.data
    await payDebt(cashier, uuid, 5_000, { paymentMethod: 'TRANSFER' })
    const detail = (await as(cashier).get(`/api/shifts/${shift.uuid}`)).body.data
    expect(detail.summary.expectedCash).toBe(110_000)
    expect(detail.incomes).toMatchObject([{ amount: 10_000, debtor: expect.any(String) }])
    await as(cashier).post(`/api/shifts/${shift.uuid}/close`, { countedCash: 110_000 })
    const del = await as(f.owner).delete(`/api/receivables/${uuid}/payments/${paid.payments[0].uuid}`)
    expect(del.body.code).toBe('SHIFT_CLOSED_PAYMENT_LOCKED')
    await setParam('CASHIER_SHIFT_ENABLED', 'false')
  })
})

describe('other debts', () => {
  const debt = (extra: object = {}, token = f.owner) =>
    as(token).post('/api/payables', { lender: 'Pak Haji', amount: 10_000_000, debtDate: today(), ...extra })
  const pay = (uuid: string, amount: number, extra: object = {}) =>
    as(f.owner).post(`/api/payables/${uuid}/payments`, { amount, paymentMethod: 'CASH', paymentDate: today(), ...extra })
  const accountUuid = async (name: string): Promise<string> =>
    (await as(f.owner).get('/api/cash/accounts')).body.data.find((a: { name: string }) => a.name === name).uuid
  type Listed = { uuid: string; kind: string }
  const list = async (q: string) => (await as(f.owner).get(`/api/payables?${q}`)).body.data

  it('a loan brings money in without being income, and paying late can cost more than was owed', async () => {
    const [bank, cash, before] = [await balance('Bank'), await balance('Brankas'), await position()]
    const res = await debt({ received: { amount: 9_800_000, accountUuid: await accountUuid('Bank') } })
    expect(res.status).toBe(201)
    const { uuid } = res.body.data
    expect(res.body.data).toMatchObject({ received: { amount: 9_800_000, account: 'Bank' }, outstanding: 10_000_000 })
    expect(await balance('Bank')).toBe(bank + 9_800_000)
    expect((await position()).debts).toBe(before.debts + 10_000_000)

    expect((await pay(uuid, 4_000_000)).body.data).toMatchObject({ outstanding: 6_000_000, paymentStatus: 'PARTIAL' })
    expect((await pay(uuid, 7_025_000)).body.code).toBe('PAYMENT_NOTE_REQUIRED')
    expect((await pay(uuid, 7_025_000, { description: '   ' })).body.code).toBe('PAYMENT_NOTE_REQUIRED')
    const last = await pay(uuid, 7_025_000, { description: 'Denda telat 2 bulan' })
    expect(last.body.data).toMatchObject({ outstanding: 0, paymentStatus: 'PAID', paidAmount: 11_025_000, adjustmentAmount: -1_025_000 })
    expect(last.body.data.payments[1]).toMatchObject({ adjustment: -1_025_000, adjustmentReason: null, description: 'Denda telat 2 bulan' })
    expect(await balance('Brankas')).toBe(cash - 11_025_000)
    expect((await position()).debts).toBe(before.debts)
    expect((await pay(uuid, 1000)).body.code).toBe('PAYMENT_ALREADY_SETTLED')

    const entries = (await as(f.owner).get('/api/cash/entries?search=pak haji')).body.data
    expect(entries.map((e: { source: string; type: string; canVoid: boolean }) => [e.source, e.type, e.canVoid]).sort()).toEqual([
      ['LOAN', 'IN', false], ['LOAN_PAYMENT', 'OUT', false], ['LOAN_PAYMENT', 'OUT', false],
    ])

    // Deleting the last payment brings the debt back without the late fee.
    const undone = await as(f.owner).delete(`/api/payables/${uuid}/payments/${last.body.data.payments[1].uuid}`)
    expect(undone.body.data).toMatchObject({ outstanding: 6_000_000, adjustmentAmount: 0, paymentStatus: 'PARTIAL' })
    expect(await balance('Brankas')).toBe(cash - 4_000_000)
  })

  it('may be settled for less, like an invoice', async () => {
    const { uuid } = (await debt({ amount: 1_000_000 })).body.data
    expect((await pay(uuid, 900_000, { settleAs: 'DISCOUNT' })).body.data).toMatchObject({ outstanding: 0, adjustmentAmount: 100_000, paymentStatus: 'PAID' })
  })

  it('can be corrected or deleted until it has payments; the money received goes with it', async () => {
    const bank = await balance('Bank')
    const received = { amount: 500_000, accountUuid: await accountUuid('Bank') }
    expect((await debt({ amount: 400_000, received })).body.code).toBe('PAYABLE_RECEIVED_TOO_MUCH')
    expect((await debt({ dueDate: daysAgo(1) })).body.code).toBe('PAYABLE_DUE_BEFORE_DEBT')
    const { uuid } = (await debt({ amount: 500_000, received })).body.data
    expect((await as(f.owner).put(`/api/payables/${uuid}`, { amount: 450_000 })).body.code).toBe('PAYABLE_RECEIVED_TOO_MUCH')
    expect((await as(f.owner).put(`/api/payables/${uuid}`, { amount: 550_000, lender: 'Bu Haji', debtDate: daysAgo(3) })).body.data).toMatchObject({ amount: 550_000, name: 'Bu Haji' })
    const entry = (await as(f.owner).get('/api/cash/entries?source=LOAN&search=bu haji')).body.data[0]
    expect(DateTime.fromISO(entry.occurredAt).toISODate()).toBe(daysAgo(3))

    const paid = (await pay(uuid, 50_000)).body.data.payments[0].uuid
    expect((await as(f.owner).delete(`/api/payables/${uuid}`)).body.code).toBe('PAYABLE_HAS_PAYMENTS')
    expect((await as(f.owner).put(`/api/payables/${uuid}`, { amount: 600_000 })).body.code).toBe('PAYABLE_HAS_PAYMENTS')
    await as(f.owner).delete(`/api/payables/${uuid}/payments/${paid}`)
    expect((await as(f.owner).delete(`/api/payables/${uuid}`)).status).toBe(200)
    expect(await balance('Bank')).toBe(bank)
  })

  it('is listed with the unpaid invoices, and either can be shown alone', async () => {
    const invoice = await newInvoice(123_000)
    const { uuid } = (await debt({ amount: 77_000, debtDate: daysAgo(9), dueDate: daysAgo(2) })).body.data
    const all = await list('limit=1000')
    expect(all.data.map((r: Listed) => r.uuid)).toEqual(expect.arrayContaining([invoice, uuid]))
    const p = await position()
    expect(all.totalOutstanding).toBe(p.payables + p.debts)
    const [invoices, others] = [await list('kind=INVOICE&limit=1000'), await list('kind=DEBT&limit=1000')]
    expect(invoices.totalOutstanding).toBe(p.payables)
    expect(others.totalOutstanding).toBe(p.debts)
    expect(others.data.every((r: Listed) => r.kind === 'DEBT')).toBe(true)
    expect((await list('status=OVERDUE')).data.map((r: Listed) => r.uuid)).toEqual([uuid])

    // Paying the invoice in its own menu takes it off this list.
    await payInvoice(invoice, 123_000)
    expect((await list('limit=1000')).data.map((r: Listed) => r.uuid)).not.toContain(invoice)
    expect((await as(f.owner).get('/api/receivables?kind=OLD')).body.data.data.every((r: Listed) => r.kind === 'OLD')).toBe(true)
  })

  it('is hidden from cashiers and from other pharmacies', async () => {
    const { uuid } = (await debt()).body.data
    expect((await as(cashier).get('/api/payables')).status).toBe(403)
    expect((await as(cashier).get(`/api/payables/${uuid}`)).status).toBe(403)
    expect((await debt({}, cashier)).status).toBe(403)
    const other = await createPharmacy()
    expect((await as(other.owner).get(`/api/payables/${uuid}`)).status).toBe(404)
    expect((await as(other.owner).get('/api/payables')).body.data.data).toEqual([])
    const foreign = (await as(other.owner).get('/api/cash/accounts')).body.data[0].uuid
    expect((await debt({ received: { amount: 1000, accountUuid: foreign } })).body.code).toBe('CASH_ACCOUNT_NOT_FOUND')
    expect((await pay(uuid, 1000, { accountUuid: foreign })).body.code).toBe('CASH_ACCOUNT_NOT_FOUND')
  })
})

describe('sale totals', () => {
  it('are whole rupiah, PPN included', async () => {
    expect((await setParam('PPN_PERCENTAGE_SELL', '11')).status).toBe(200)
    const sell = async (sellingPrice: number, quantityPieces: number) =>
      (await as(f.owner).post('/api/sales', { details: [{ stockDetailUuid: batchUuid, quantityPieces, sellingPrice }], payment: { paymentMethod: 'CASH' } })).body.data
    expect(await sell(15_250.5, 1)).toMatchObject({ ppnAmount: 1678, grandTotal: 16_929, paidAmount: 16_929 })
    expect(await sell(1_333, 3)).toMatchObject({ ppnAmount: 440, grandTotal: 4_439, paidAmount: 4_439 })
    await setParam('PPN_PERCENTAGE_SELL', '0')
  })
})

describe('money settings', () => {
  it('the two separators are never the same, and wrong values are refused', async () => {
    expect((await setParam('CURRENCY_THOUSAND_SEPARATOR', 'COMMA')).status).toBe(200)
    expect((await param('CURRENCY_DECIMAL_SEPARATOR')).value).toBe('DOT')
    expect((await setParam('CURRENCY_DECIMAL_SEPARATOR', 'COMMA')).status).toBe(200)
    expect((await param('CURRENCY_THOUSAND_SEPARATOR')).value).toBe('DOT')
    expect((await setParam('CURRENCY_THOUSAND_SEPARATOR', ';')).status).toBe(400)
    expect((await setParam('CURRENCY_DECIMAL_DIGITS', '3')).status).toBe(400)
    expect((await setParam('PAYMENT_ROUNDING_LIMIT', '-1')).status).toBe(400)
  })

  it('every user gets them with the session, and the limit is followed', async () => {
    await setParam('CURRENCY_DECIMAL_DIGITS', '2')
    await setParam('PAYMENT_ROUNDING_LIMIT', '500')
    const me = await api.get('/api/auth/me').set('Authorization', `Bearer ${cashier}`)
    expect(me.body.data.currentPharmacy.money).toEqual({ thousandSeparator: 'DOT', decimalDigits: 2, roundingLimit: 500 })
    expect((await payInvoice(await newInvoice(10_000), 10_501, 'ROUNDING')).body.code).toBe('PAYMENT_OVER_LIMIT')
  })
})
