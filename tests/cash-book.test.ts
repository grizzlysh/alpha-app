import { beforeAll, describe, expect, it } from 'vitest'
import { DateTime } from 'luxon'
import { NEW_PASSWORD, PharmacyFixture, addStaff, as, createPharmacy, enter, futureDate, uid } from './helpers'

// The cash book: sales, refunds and invoice payments land in it by themselves;
// other income and expenses are typed in, and staff expenses get reviewed.
let f: PharmacyFixture
let cashier: string
let batchUuid: string
let medicineUuid: string
let distributorUuid: string
let signerUuid: string
let customerUuid: string

interface Account {
  uuid: string
  name: string
  kind: 'CASH' | 'NON_CASH'
  balance: number
  inTills: number
}

const accounts = async (): Promise<Account[]> => (await as(f.owner).get('/api/cash/accounts')).body.data
const balance = async (name: string): Promise<number> => (await accounts()).find((a) => a.name === name)!.balance
const category = async (type: 'IN' | 'OUT', name: string): Promise<string> =>
  (await as(f.owner).get(`/api/cash/categories?type=${type}`)).body.data.find((c: { name: string }) => c.name === name).uuid
const today = (): string => DateTime.now().setZone('Asia/Jakarta').toISODate()!
const daysAgo = (days: number): string => DateTime.now().setZone('Asia/Jakarta').minus({ days }).toISODate()!

const sell = (token: string, method: 'CASH' | 'TRANSFER', extra: object = {}) =>
  as(token).post('/api/sales', { details: [{ stockDetailUuid: batchUuid, quantityPieces: 1 }], payment: { paymentMethod: method }, ...extra })

const setParam = async (key: string, value: string): Promise<void> => {
  const param = (await as(f.owner).get(`/api/business-parameters?search=${key}`)).body.data.find((p: { key: string }) => p.key === key)
  expect((await as(f.owner).put(`/api/business-parameters/${param.uuid}`, { value })).status).toBe(200)
}

beforeAll(async () => {
  f = await createPharmacy()
  await addStaff(f, 'HEAD_PHARMACIST')
  signerUuid = (await addStaff(f, 'PHARMACIST')).uuid
  cashier = await enter((await addStaff(f, 'CASHIER')).email, NEW_PASSWORD, f.pharmacyUuid)
  await as(f.owner).post('/api/catalog/import', {
    medicines: [{ name: 'Obat Kas', unit: 'Strip', shape: 'Tablet', type: 'Obat Bebas', class: 'Analgesik', ingredients: ['paracetamol 500 mg'] }],
  })
  distributorUuid = (await as(f.owner).post('/api/distributors', { name: 'PT Kas Farma', phone: '021555' })).body.data.uuid
  const rows = [{ medicine: 'Obat Kas', batchNumber: 'KAS-1', expiryDate: futureDate(1), quantityPieces: 100, purchasePrice: 1000, sellingPrice: 2000, distributor: 'PT Kas Farma' }]
  expect((await as(f.owner).post('/api/data-transfer/opening-stock', { signedByUuid: signerUuid, rows })).body.data.created).toBe(1)
  medicineUuid = (await as(f.owner).get('/api/medicines?search=Obat Kas')).body.data[0].uuid
  batchUuid = (await as(f.owner).get(`/api/stock/details?medicineUuid=${medicineUuid}`)).body.data[0].uuid
  customerUuid = (await as(f.owner).post('/api/customers', { customerType: 'PATIENT', name: `Pasien ${uid()}` })).body.data.uuid
})

describe('cash book', () => {
  it('starts with a cash and a non-cash account, and leaves the opening stock out', async () => {
    expect(await accounts()).toMatchObject([
      { name: 'Brankas', kind: 'CASH', balance: 0 },
      { name: 'Bank', kind: 'NON_CASH', balance: 0 },
    ])
  })

  it('opening balance: money recorded earlier is already in it', async () => {
    expect((await sell(cashier, 'CASH')).status).toBe(201)
    expect(await balance('Brankas')).toBeGreaterThan(0)
    for (const [name, openingBalance] of [['Brankas', 1_000_000], ['Bank', 5_000_000]] as const) {
      const { uuid } = (await accounts()).find((a) => a.name === name)!
      expect((await as(f.owner).put(`/api/cash/accounts/${uuid}/opening-balance`, { openingBalance })).status).toBe(200)
    }
    expect(await balance('Brankas')).toBe(1_000_000)
    expect(await balance('Bank')).toBe(5_000_000)
  })

  it('a sale goes to the account of its payment method, and a refund takes it back out', async () => {
    const cash = (await sell(cashier, 'CASH')).body.data
    const transfer = (await sell(cashier, 'TRANSFER')).body.data
    expect(await balance('Brankas')).toBe(1_000_000 + cash.grandTotal)
    expect(await balance('Bank')).toBe(5_000_000 + transfer.grandTotal)

    for (const s of [cash, transfer]) {
      expect((await as(cashier).patch(`/api/sales/${s.uuid}/refund`, { description: 'Salah obat' })).status).toBe(200)
    }
    expect(await balance('Brankas')).toBe(1_000_000)
    expect(await balance('Bank')).toBe(5_000_000)
  })

  it('a credit sale counts only what is paid: the down payment, then the instalments', async () => {
    const credit = { saleType: 'CREDIT', customerUuid, payment: undefined }
    const sale = (await sell(cashier, 'CASH', { ...credit, downPayment: { amount: 500, paymentMethod: 'CASH' } })).body.data
    expect(sale).toMatchObject({ paidAmount: 500, payment: { paymentStatus: 'PARTIAL' } })
    expect(await balance('Brankas')).toBe(1_000_500)

    const rest = sale.grandTotal - 500
    const pay = (paymentMethod: string) => as(cashier).post(`/api/sales/${sale.uuid}/payment`, { paidAmount: rest, paymentMethod, paymentDate: today() })
    expect((await pay('CREDIT')).status).toBe(422)
    expect((await pay('TRANSFER')).status).toBe(200)
    expect(await balance('Bank')).toBe(5_000_000 + rest)

    // Correcting the method moves the money; deleting the payment removes it.
    const history = (await as(f.owner).get(`/api/sales/${sale.uuid}/payment`)).body.data.history
    const instalment = history.find((h: { paymentMethod: string }) => h.paymentMethod === 'TRANSFER')
    expect((await as(f.owner).patch(`/api/sales/${sale.uuid}/payment/history/${instalment.uuid}`, { paymentMethod: 'CASH' })).status).toBe(200)
    expect(await balance('Bank')).toBe(5_000_000)
    expect(await balance('Brankas')).toBe(1_000_500 + rest)
    expect((await as(f.owner).delete(`/api/sales/${sale.uuid}/payment/history/${instalment.uuid}`)).status).toBeLessThan(300)
    expect(await balance('Brankas')).toBe(1_000_500)
    expect((await as(f.owner).get('/api/cash/position')).body.data.receivables).toBe(rest)

    const full = await sell(cashier, 'CASH', { ...credit, downPayment: { amount: 99_999_999, paymentMethod: 'CASH' } })
    expect(full.body.code).toBe('DOWN_PAYMENT_TOO_LARGE')
  })

  it('an invoice payment leaves the chosen account; what is unpaid is a debt, stock is valued at cost', async () => {
    const before = (await as(f.owner).get('/api/cash/position')).body.data
    const invoice = await as(f.owner).post('/api/invoices', {
      distributorUuid,
      signedByUuid: signerUuid,
      invoiceNumber: `INV-${uid()}`,
      invoiceDate: today(),
      receiveDate: today(),
      dueDate: today(),
      discountPercentage: 0,
      ppnPercentage: 10,
      details: [
        { medicineUuid, batchNumber: 'KAS-2', expiryDate: futureDate(1), quantityBox: 10, quantityPerBox: 10, quantityPieces: 100, price: 10000, discountPercentage: 0 },
      ],
    })
    expect(invoice.status).toBe(201)
    const after = (await as(f.owner).get('/api/cash/position')).body.data
    expect(after.payables - before.payables).toBe(110_000)
    expect(after.stockValue - before.stockValue).toBe(110_000) // with PPN: that is what it cost

    await as(f.owner).post('/api/cash/accounts', { name: 'BCA', kind: 'NON_CASH', openingBalance: 300_000 })
    const all = await accounts()
    const pay = (paymentMethod: string, account: string) =>
      as(f.owner).post(`/api/invoices/${invoice.body.data.uuid}/payment`, {
        amount: 60_000, paymentMethod, paymentDate: today(), accountUuid: all.find((a) => a.name === account)!.uuid,
      })
    expect((await pay('TRANSFER', 'Brankas')).body.code).toBe('CASH_ACCOUNT_KIND_MISMATCH')
    expect((await pay('TRANSFER', 'BCA')).status).toBeLessThan(300)
    expect(await balance('BCA')).toBe(240_000)
    expect((await as(f.owner).get('/api/cash/position')).body.data.payables - before.payables).toBe(50_000)
  })

  it('staff expenses wait for review; a rejected one is out until it is paid back', async () => {
    const start = await balance('Brankas')
    const categoryUuid = await category('OUT', 'Lain-lain')
    const bank = (await accounts()).find((a) => a.name === 'Bank')!
    // The account a cashier asks for is ignored: only the cash account.
    const spend = async (amount: number) =>
      (await as(cashier).post('/api/cash/entries', { type: 'OUT', categoryUuid, amount, note: 'Galon', accountUuid: bank.uuid })).body.data
    const galon = await spend(20_000)
    expect(galon).toMatchObject({ status: 'PENDING', account: { name: 'Brankas' }, canVoid: true })
    expect(await balance('Brankas')).toBe(start - 20_000)

    expect((await as(cashier).patch(`/api/cash/entries/${galon.uuid}/approve`)).status).toBe(403)
    expect((await as(f.owner).patch(`/api/cash/entries/${galon.uuid}/approve`)).body.data.status).toBe('APPROVED')
    expect((await as(f.owner).patch(`/api/cash/entries/${galon.uuid}/reject`, { reason: 'x' })).body.code).toBe('CASH_ENTRY_STATUS_CHANGED')
    expect((await as(cashier).patch(`/api/cash/entries/${galon.uuid}/void`, { reason: 'x' })).body.code).toBe('CASH_ENTRY_NOT_VOIDABLE')

    const snack = await spend(15_000)
    expect((await as(f.owner).patch(`/api/cash/entries/${snack.uuid}/reject`, { reason: 'Bukan keperluan apotek' })).body.data.status).toBe('REJECTED')
    expect(await balance('Brankas')).toBe(start - 35_000)
    expect((await as(f.owner).patch(`/api/cash/entries/${snack.uuid}/repaid`)).body.data.status).toBe('REPAID')
    expect(await balance('Brankas')).toBe(start - 20_000)

    const typo = await spend(99_000)
    expect((await as(cashier).patch(`/api/cash/entries/${typo.uuid}/void`, { reason: 'Salah ketik' })).body.data.status).toBe('VOID')
    expect(await balance('Brankas')).toBe(start - 20_000)
  })

  it('a cashier sees only their own entries, and no balances', async () => {
    const list = (await as(cashier).get('/api/cash/entries')).body
    expect(list.meta.total).toBe(3)
    for (const path of ['accounts', 'summary', 'position']) expect((await as(cashier).get(`/api/cash/${path}`)).status).toBe(403)
    expect((await as(cashier).post('/api/cash/transfers', {})).status).toBe(403)
  })

  it('staff record other income for review, but not in the manager-only categories', async () => {
    const start = await balance('Brankas')
    const modal = await category('IN', 'Modal')
    const seen = (await as(cashier).get('/api/cash/categories?type=IN')).body.data.map((c: { name: string }) => c.name)
    expect(seen).toEqual(['Hibah', 'Lain-lain'])
    const earn = (categoryUuid: string) => as(cashier).post('/api/cash/entries', { type: 'IN', categoryUuid, amount: 30_000 })
    expect((await earn(modal)).body.code).toBe('CASH_CATEGORY_MANAGER_ONLY')

    const kardus = (await earn(await category('IN', 'Lain-lain'))).body.data
    expect(kardus).toMatchObject({ status: 'PENDING', type: 'IN', account: { name: 'Brankas' }, canVoid: true })
    expect(await balance('Brankas')).toBe(start + 30_000)
    const review = (await as(f.owner).get('/api/notifications')).body.data.items.find((n: { type: string }) => n.type === 'CASH_REVIEW_PENDING')
    expect(review).toMatchObject({ count: 1, link: '/cash?tab=income&status=PENDING' })

    // Wrong income is cancelled, not "rejected until paid back".
    expect((await as(f.owner).patch(`/api/cash/entries/${kardus.uuid}/reject`, { reason: 'x' })).body.code).toBe('CASH_INCOME_NOT_REJECTABLE')
    expect((await as(f.owner).patch(`/api/cash/entries/${kardus.uuid}/void`, { reason: 'Salah catat' })).body.data.status).toBe('VOID')
    expect(await balance('Brankas')).toBe(start)
  })

  it('income, transfers and the period summary', async () => {
    const all = await accounts()
    const id = (name: string): string => all.find((a) => a.name === name)!.uuid
    const before = (await as(f.owner).get('/api/cash/summary')).body.data
    expect(before.closingBalance).toBeCloseTo(all.reduce((s, a) => s + a.balance, 0), 2)

    await as(f.owner).post('/api/cash/entries', { type: 'IN', categoryUuid: await category('IN', 'Modal'), amount: 700_000, accountUuid: id('Bank') })
    expect((await as(f.owner).post('/api/cash/transfers', { fromUuid: id('Bank'), toUuid: id('Brankas'), amount: 200_000 })).status).toBe(201)
    const after = (await as(f.owner).get(`/api/cash/summary?dateFrom=${today()}&dateTo=${today()}`)).body.data
    // A transfer is neither income nor expense.
    expect(after.totalIn - before.totalIn).toBe(700_000)
    expect(after.totalOut).toBe(before.totalOut)
    expect(after.closingBalance - before.closingBalance).toBe(700_000)
    expect(after.closingBalance).toBeCloseTo(after.openingBalance + after.totalIn - after.totalOut, 2)

    // Undoing one half undoes both.
    const half = (await as(f.owner).get('/api/cash/entries?source=TRANSFER')).body.data[0]
    await as(f.owner).patch(`/api/cash/entries/${half.uuid}/void`, { reason: 'Salah rekening' })
    expect(await balance('Bank')).toBe(all.find((a) => a.name === 'Bank')!.balance + 700_000)
    expect(await balance('Brankas')).toBe(all.find((a) => a.name === 'Brankas')!.balance)
  })

  it('an expense dated before the opening balance is listed but does not change the balance', async () => {
    const start = await balance('Brankas')
    const brankas = (await accounts()).find((a) => a.name === 'Brankas')!
    const old = { type: 'OUT', categoryUuid: await category('OUT', 'Air'), amount: 50_000, accountUuid: brankas.uuid }
    expect((await as(f.owner).post('/api/cash/entries', { ...old, date: daysAgo(3) })).body.data.counted).toBe(false)
    expect(await balance('Brankas')).toBe(start)
    expect((await as(f.owner).post('/api/cash/entries', { ...old, date: daysAgo(-2) })).body.code).toBe('CASH_DATE_IN_FUTURE')
  })

  it('a till is part of the cash account; closing it short takes the difference off', async () => {
    await setParam('CASHIER_SHIFT_ENABLED', 'true')
    const categoryUuid = await category('OUT', 'Lain-lain')
    expect((await as(cashier).post('/api/cash/entries', { type: 'OUT', categoryUuid, amount: 1000 })).body.code).toBe('SHIFT_NOT_OPEN')

    const start = await balance('Brankas')
    const shift = (await as(cashier).post('/api/shifts', { openingCash: 200_000 })).body.data
    const till = async () => (await accounts()).find((a) => a.name === 'Brankas')!
    expect(await till()).toMatchObject({ balance: start, inTills: 200_000 })

    const fromTill = (await as(cashier).post('/api/cash/entries', { type: 'OUT', categoryUuid, amount: 20_000 })).body.data
    expect(fromTill.shift.shiftNumber).toBe(shift.shiftNumber)
    // Other income goes into the same till.
    const sold = (await as(cashier).post('/api/cash/entries', { type: 'IN', categoryUuid: await category('IN', 'Lain-lain'), amount: 5_000 })).body.data
    expect(sold.shift.shiftNumber).toBe(shift.shiftNumber)
    // The owner pays from the safe meanwhile: listed with the shift, not taken from its till.
    const brankas = await till()
    await as(f.owner).post('/api/cash/entries', { type: 'OUT', categoryUuid, amount: 50_000, accountUuid: brankas.uuid })
    expect(await till()).toMatchObject({ balance: start - 65_000, inTills: 185_000 })
    const detail = (await as(f.owner).get(`/api/shifts/${shift.uuid}`)).body.data
    expect(detail.summary).toMatchObject({ cashIn: 5_000, cashOut: 20_000, expectedCash: 185_000 })
    expect(detail).toMatchObject({ incomes: [{ amount: 5_000 }], expenses: [{ amount: 20_000 }], otherExpenses: [{ amount: 50_000 }] })
    expect((await as(cashier).get(`/api/shifts/${shift.uuid}`)).body.data.otherExpenses).toEqual([])

    expect((await as(cashier).post(`/api/shifts/${shift.uuid}/close`, { countedCash: 175_000, note: 'Kurang' })).status).toBe(200)
    expect(await till()).toMatchObject({ balance: start - 75_000, inTills: 0 })
    expect((await as(f.owner).patch(`/api/cash/entries/${fromTill.uuid}/void`, { reason: 'x' })).body.code).toBe('CASH_ENTRY_SHIFT_CLOSED')
    await setParam('CASHIER_SHIFT_ENABLED', 'false')
  })

  it('reminds about a monthly expense until it is recorded', async () => {
    const due = async () =>
      (await as(f.owner).get('/api/notifications')).body.data.items.find((n: { type: string }) => n.type === 'CASH_EXPENSE_DUE')
    const listrik = await category('OUT', 'Listrik')
    expect((await as(f.owner).put(`/api/cash/categories/${listrik}`, { reminderDay: 1 })).status).toBe(200)
    expect(await due()).toMatchObject({ count: 1, data: { names: 'Listrik' } })
    const bank = (await accounts()).find((a) => a.name === 'Bank')!
    await as(f.owner).post('/api/cash/entries', { type: 'OUT', categoryUuid: listrik, amount: 750_000, accountUuid: bank.uuid })
    expect(await due()).toBeUndefined()
  })

  it('keeps used accounts and categories, and always one default per kind', async () => {
    const all = await accounts()
    const id = (name: string): string => all.find((a) => a.name === name)!.uuid
    expect((await as(f.owner).delete(`/api/cash/accounts/${id('BCA')}`)).body.code).toBe('CASH_ACCOUNT_IN_USE')
    expect((await as(f.owner).delete(`/api/cash/categories/${await category('OUT', 'Listrik')}`)).body.code).toBe('CASH_CATEGORY_IN_USE')
    expect((await as(f.owner).put(`/api/cash/accounts/${id('Bank')}`, { isActive: false })).body.code).toBe('CASH_DEFAULT_ACCOUNT_ACTIVE')
    expect((await as(f.owner).put(`/api/cash/accounts/${id('BCA')}`, { isDefault: true })).status).toBe(200)
    expect((await as(f.owner).put(`/api/cash/accounts/${id('Bank')}`, { isActive: false, name: 'Bank lama' })).status).toBe(200)
    expect((await as(f.owner).post('/api/cash/accounts', { name: 'BCA', kind: 'NON_CASH' })).body.code).toBe('CASH_NAME_TAKEN')
    const before = await balance('BCA')
    const sale = (await sell(cashier, 'TRANSFER')).body.data
    expect(await balance('BCA')).toBe(before + sale.grandTotal)
  })

  it('another pharmacy cannot touch these records', async () => {
    const other = await createPharmacy()
    const entry = (await as(f.owner).get('/api/cash/entries?source=MANUAL')).body.data[0]
    expect((await as(other.owner).patch(`/api/cash/entries/${entry.uuid}/void`, { reason: 'x' })).status).toBe(404)
    expect((await as(other.owner).put(`/api/cash/accounts/${(await accounts())[0].uuid}`, { name: 'X' })).status).toBe(404)
  })
})
