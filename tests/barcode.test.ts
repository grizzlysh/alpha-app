import { beforeAll, describe, expect, it } from 'vitest'
import { NEW_PASSWORD, PharmacyFixture, addStaff, as, createPharmacy, enter, futureDate } from './helpers'
import { arrivalKey, buildBatchBarcode, isBatchBarcode } from '../src/utils/generateBarcode'

// One medicine with two batches, each with its own barcode.
let f: PharmacyFixture
let medicineUuid: string
let cashier: { email: string; uuid: string }
let pharmacistUuid: string
let distributorUuid: string

beforeAll(async () => {
  f = await createPharmacy()
  const pharmacist = await addStaff(f, 'PHARMACIST')
  pharmacistUuid = pharmacist.uuid
  cashier = await addStaff(f, 'CASHIER')
  await addStaff(f, 'HEAD_PHARMACIST')
  await as(f.owner).post('/api/catalog/import', {
    medicines: [
      { name: 'Amlodipin Barcode', unit: 'Strip', shape: 'Tablet', type: 'Obat Bebas', class: 'Antihipertensi', ingredients: ['amlodipine'] },
      { name: 'Kedatangan Barcode', unit: 'Strip', shape: 'Tablet', type: 'Obat Bebas', class: 'Antihipertensi', ingredients: ['amlodipine'] },
    ],
  })
  distributorUuid = (await as(f.owner).post('/api/distributors', { name: 'PT Barcode Farma', phone: '021888' })).body.data.uuid
  const rows = [
    { medicine: 'Amlodipin Barcode', batchNumber: 'LATE-1', expiryDate: futureDate(2), quantityPieces: 10, purchasePrice: 400, sellingPrice: 600, distributor: 'PT Barcode Farma' },
    { medicine: 'Amlodipin Barcode', batchNumber: 'EARLY-1', expiryDate: futureDate(1), quantityPieces: 8, purchasePrice: 400, sellingPrice: 600, distributor: 'PT Barcode Farma' },
  ]
  const imported = await as(f.owner).post('/api/data-transfer/opening-stock', { signedByUuid: pharmacist.uuid, rows })
  expect(imported.body.data.created).toBe(2)
  medicineUuid = (await as(f.owner).get('/api/medicines?search=Amlodipin Barcode')).body.data[0].uuid
})

describe('batch barcodes', () => {
  it('every batch gets "2" + arrival date + day sequence; medicines have none', async () => {
    const batches = (await as(f.owner).get(`/api/stock/details?medicineUuid=${medicineUuid}`)).body.data
    const codes: string[] = batches.map((d: { barcode: string }) => d.barcode)
    expect(codes).toHaveLength(2)
    // Opening stock arrives today.
    const today = await arrivalKey(new Date())
    for (const code of codes) expect(isBatchBarcode(code, today)).toBe(true)
    // Same arrival day: consecutive numbers.
    const seqs = codes.map((c) => Number(c.slice(7, 12))).sort((a, b) => a - b)
    expect(seqs[1] - seqs[0]).toBe(1)

    // A barcode sent for a medicine is ignored: medicines no longer carry one.
    const saved = await as(f.owner).put(`/api/medicines/${medicineUuid}`, { barcode: '8992772110136' })
    expect(saved.status).toBe(200)
    expect(saved.body.data.barcode).toBeUndefined()
  })

  it('an invoice\'s batches carry its arrival date, numbered in order', async () => {
    const arrivalMedicine = (await as(f.owner).get('/api/medicines?search=Kedatangan Barcode')).body.data[0].uuid
    const detail = (batchNumber: string): Record<string, unknown> => ({
      medicineUuid: arrivalMedicine, batchNumber, expiryDate: futureDate(2), quantityBox: 1, quantityPerBox: 10, quantityPieces: 10, price: 4000,
    })
    const res = await as(f.owner).post('/api/invoices', {
      distributorUuid, signedByUuid: pharmacistUuid, invoiceNumber: `BC-INV-${Date.now()}`,
      invoiceDate: '2026-03-14', dueDate: '2026-04-14', receiveDate: '2026-03-15',
      details: [detail('ARR-1'), detail('ARR-2')],
    })
    expect(res.status).toBe(201)
    const all = (await as(f.owner).get(`/api/stock/details?medicineUuid=${arrivalMedicine}`)).body.data
    const codes = ['arr-1', 'arr-2'].map((b) => all.find((d: { batchNumber: string }) => d.batchNumber === b).barcode as string)
    for (const code of codes) expect(isBatchBarcode(code, '260315')).toBe(true)
    expect(Number(codes[1].slice(7, 12)) - Number(codes[0].slice(7, 12))).toBe(1)
  })

  it('the format is checked: check digit, real date, and the arrival day', () => {
    const code = buildBatchBarcode('261224', 1)
    expect(code).toMatch(/^226122400001\d$/)
    expect(isBatchBarcode(code)).toBe(true)
    expect(isBatchBarcode(code, '261224')).toBe(true)
    expect(isBatchBarcode(code, '261225')).toBe(false) // another arrival day
    expect(isBatchBarcode(code.slice(0, 12) + ((Number(code[12]) + 1) % 10))).toBe(false) // wrong check digit
    expect(isBatchBarcode(buildBatchBarcode('261340', 1))).toBe(false) // no such date
    expect(isBatchBarcode(buildBatchBarcode('261224', 0))).toBe(false) // sequences start at 1
    expect(isBatchBarcode('1766480123456789')).toBe(false) // old 16-digit code
    expect(isBatchBarcode('BC-LATE-1')).toBe(false) // seed code
  })

  it('a scan finds the exact batch, or one item of it', async () => {
    const token = await enter(cashier.email, NEW_PASSWORD, f.pharmacyUuid)
    const [, late] = (await as(token).get(`/api/stock/details?medicineUuid=${medicineUuid}`)).body.data
    const byBatch = (await as(token).get(`/api/stock/details?barcode=${late.barcode}`)).body.data
    expect(byBatch.map((d: { batchNumber: string }) => d.batchNumber.toUpperCase())).toEqual(['LATE-1'])
    expect(byBatch[0].scanMatch).toBe('BATCH')

    // One item of a batch: the batch code plus "-" and the item number.
    const byItem = (await as(token).get(`/api/stock/details?barcode=${late.barcode}-007`)).body.data
    expect(byItem).toHaveLength(1)
    expect(byItem[0]).toMatchObject({ uuid: late.uuid, scanMatch: 'ITEM' })

    expect((await as(token).get('/api/stock/details?barcode=NOPE-404')).body.data).toEqual([])
  })
})

describe('batch label and stock card', () => {
  it('the label carries the batch and the medicine total', async () => {
    const early = (await as(f.owner).get(`/api/stock/details?medicineUuid=${medicineUuid}`)).body.data[0]
    const label = (await as(f.owner).get(`/api/stock/details/${early.uuid}/label`)).body.data
    expect(label.batch.batchNumber.toUpperCase()).toBe('EARLY-1')
    expect(label.medicine.barcode).toBeUndefined()
    expect(label.medicineTotalPieces).toBe(18)
    expect(label.lines).toBeUndefined()
    expect((await as(f.owner).get('/api/stock/details/00000000-0000-4000-8000-000000000000/label')).status).toBe(404)
  })

  it('labels for many batches: by medicine (in-stock batches, earliest expiry first) or by batch', async () => {
    const byMedicine = await as(f.owner).post('/api/stock/labels', { medicineUuids: [medicineUuid] })
    expect(byMedicine.status).toBe(200)
    const batches = byMedicine.body.data.map((l: { batch: { batchNumber: string } }) => l.batch.batchNumber.toUpperCase())
    expect(batches).toEqual(['EARLY-1', 'LATE-1'])
    expect(byMedicine.body.data[0]).toMatchObject({ medicine: { uuid: medicineUuid }, sellingPrice: expect.any(Number) })

    const late = byMedicine.body.data[1].batch.uuid
    const byBatch = (await as(f.owner).post('/api/stock/labels', { stockDetailUuids: [late] })).body.data
    expect(byBatch).toHaveLength(1)
    expect((await as(f.owner).post('/api/stock/labels', {})).status).toBe(422)
    // "Print all" with the list's filter: by name, and an expiry filter finds none here.
    const all = (await as(f.owner).post('/api/stock/labels', { filter: { search: 'Amlodipin Barcode' } })).body.data
    expect(all.map((l: { batch: { batchNumber: string } }) => l.batch.batchNumber.toUpperCase())).toEqual(['EARLY-1', 'LATE-1'])
    expect((await as(f.owner).post('/api/stock/labels', { filter: { search: 'Amlodipin Barcode', isExpired: true } })).body.data).toEqual([])
    // Another pharmacy's batch is never returned.
    const other = await createPharmacy()
    expect((await as(other.owner).post('/api/stock/labels', { stockDetailUuids: [late] })).body.data).toEqual([])
  })

  it('the medicine card has one row per day over all batches', async () => {
    const token = await enter(cashier.email, NEW_PASSWORD, f.pharmacyUuid)
    const [early, late] = (await as(token).get(`/api/stock/details?medicineUuid=${medicineUuid}`)).body.data
    for (const [uuid, qty] of [[early.uuid, 3], [late.uuid, 2]] as const) {
      const sale = await as(token).post('/api/sales', {
        details: [{ stockDetailUuid: uuid, quantityPieces: qty }],
        paidAmount: 100000,
        payment: { paymentMethod: 'CASH' },
      })
      expect(sale.status).toBe(201)
    }

    const card = (await as(f.owner).get(`/api/stock/medicines/${medicineUuid}/card`)).body.data
    expect(card.totalPieces).toBe(13)
    expect(card.closingBalance).toBe(13)
    expect(card.batches.map((b: { batchNumber: string }) => b.batchNumber.toUpperCase())).toEqual(['EARLY-1', 'LATE-1'])
    // Opening stock and both sales happen today: one row.
    expect(card.days).toHaveLength(1)
    expect(card.days[0]).toMatchObject({ in: 18, out: 5, balance: 13, sales: 2 })
    expect(card.openingBalance).toBe(0)

    // A period before anything happened: no rows, balance 0.
    const old = (await as(f.owner).get(`/api/stock/medicines/${medicineUuid}/card?from=2020-01-01&to=2020-01-31`)).body.data
    expect(old).toMatchObject({ days: [], openingBalance: 0, closingBalance: 0 })

    expect((await as(f.owner).get(`/api/stock/medicines/${medicineUuid}/card?from=2026-02-01&to=2026-01-01`)).status).toBe(422)
    expect((await as(f.owner).get('/api/stock/medicines/00000000-0000-4000-8000-000000000000/card')).status).toBe(404)
  })
})
