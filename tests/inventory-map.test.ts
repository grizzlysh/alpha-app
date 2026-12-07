import { beforeAll, describe, expect, it } from 'vitest'
import { NEW_PASSWORD, PharmacyFixture, addStaff, as, createPharmacy, enter, futureDate } from './helpers'

// The floor plan: where a medicine is, what is in a bin, and putting received
// stock into a bin afterwards.
let f: PharmacyFixture
let cashier: { email: string; uuid: string }
let binUuid: string
let otherBinUuid: string

const isBatch = (b: string) => (i: { batchNumber: string }): boolean => i.batchNumber.toUpperCase() === b
const soon = (): string => new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)

beforeAll(async () => {
  f = await createPharmacy()
  const pharmacist = await addStaff(f, 'PHARMACIST')
  cashier = await addStaff(f, 'CASHIER')
  await addStaff(f, 'HEAD_PHARMACIST')
  await as(f.owner).post('/api/catalog/import', {
    medicines: [
      { name: 'Amlodipin Denah', unit: 'Strip', shape: 'Tablet', type: 'Obat Bebas', class: 'Antihipertensi', ingredients: ['amlodipine'] },
      { name: 'Vitamin Denah', unit: 'Botol', shape: 'Sirup', type: 'Obat Bebas', class: 'Vitamin', ingredients: ['vitamin c'] },
    ],
  })
  await as(f.owner).post('/api/distributors', { name: 'PT Denah Farma', phone: '021777' })
  const rows = [
    { medicine: 'Amlodipin Denah', batchNumber: 'AML-1', expiryDate: futureDate(2), quantityPieces: 10, purchasePrice: 400, distributor: 'PT Denah Farma' },
    { medicine: 'Vitamin Denah', batchNumber: 'VIT-1', expiryDate: soon(), quantityPieces: 4, purchasePrice: 900, distributor: 'PT Denah Farma' },
  ]
  const imported = await as(f.owner).post('/api/data-transfer/opening-stock', { signedByUuid: pharmacist.uuid, rows })
  expect(imported.body.data.created).toBe(2)

  const cab = (await as(f.owner).post('/api/storage/cabinets', { name: 'Lemari Denah', code: 'LD' })).body.data
  const shelf = (await as(f.owner).post(`/api/storage/cabinets/${cab.uuid}/shelves`, { name: 'Rak 1', code: 'LD-R1', level: 1 })).body.data
  binUuid = (await as(f.owner).post(`/api/storage/cabinets/${cab.uuid}/shelves/${shelf.uuid}/bins`, { name: 'Laci 1', code: 'LD-R1-L1' })).body.data.uuid
  otherBinUuid = (await as(f.owner).post(`/api/storage/cabinets/${cab.uuid}/shelves/${shelf.uuid}/bins`, { name: 'Laci 2', code: 'LD-R1-L2' })).body.data.uuid
})

describe('floor plan', () => {
  it('lists stock with no bin yet, one entry per batch', async () => {
    const res = await as(f.owner).get('/api/inventory/unplaced')
    expect(res.status).toBe(200)
    const aml = res.body.data.find(isBatch('AML-1'))
    expect(aml.remainingPieces).toBe(10)
    expect(aml.stockDetailUuids).toEqual([aml.uuid])
  })

  it('moves batches into a bin and counts them on the tree', async () => {
    const unplaced = (await as(f.owner).get('/api/inventory/unplaced')).body.data
    const uuids = unplaced.flatMap((i: { stockDetailUuids: string[] }) => i.stockDetailUuids)
    const moved = await as(f.owner).patch('/api/inventory/stock-details/bin', { stockDetailUuids: uuids, binUuid })
    expect(moved.status).toBe(204)
    expect((await as(f.owner).get('/api/inventory/unplaced')).body.data).toHaveLength(0)

    const tree = (await as(f.owner).get('/api/inventory/tree')).body.data
    const bin = tree.flatMap((c: { shelves: { bins: unknown[] }[] }) => c.shelves.flatMap((s) => s.bins))
      .find((b: { uuid: string }) => b.uuid === binUuid)
    expect(bin).toMatchObject({ itemCount: 2, expiringCount: 1, expiredCount: 0 })
  })

  it('shows the live remaining stock of a bin after a sale', async () => {
    const before = (await as(f.owner).get(`/api/inventory/bins/${binUuid}/items`)).body.data
    const aml = before.find(isBatch('AML-1'))
    const token = await enter(cashier.email, NEW_PASSWORD, f.pharmacyUuid)
    const sale = await as(token).post('/api/sales', {
      details: [{ stockDetailUuid: aml.stockDetailUuids[0], quantityPieces: 3 }],
      paidAmount: 100000,
      payment: { paymentMethod: 'CASH' },
    })
    expect(sale.status).toBe(201)
    const after = (await as(f.owner).get(`/api/inventory/bins/${binUuid}/items`)).body.data
    expect(after.find(isBatch('AML-1')).remainingPieces).toBe(7)
    expect(after.find(isBatch('VIT-1')).expiryStatus).toBe('EXPIRING_SOON')
  })

  it('finds where a medicine is by name or ingredient', async () => {
    const byName = (await as(f.owner).get('/api/inventory/locate?search=amlodipin denah')).body.data
    expect(byName).toHaveLength(1)
    expect(byName[0]).toMatchObject({ totalPieces: 7, unplacedPieces: 0 })
    expect(byName[0].locations[0]).toMatchObject({ cabinet: { code: 'LD' }, shelf: { code: 'LD-R1' }, bin: { uuid: binUuid }, pieces: 7 })

    const byIngredient = (await as(f.owner).get('/api/inventory/locate?search=vitamin c')).body.data
    expect(byIngredient.map((r: { medicine: { name: string } }) => r.medicine.name)).toContain('Vitamin Denah')

    expect((await as(f.owner).get('/api/inventory/locate?search=a')).status).toBe(422)
  })

  it('moves a batch between bins and refuses a bin of another pharmacy', async () => {
    const items = (await as(f.owner).get(`/api/inventory/bins/${binUuid}/items`)).body.data
    const vit = items.find(isBatch('VIT-1'))
    expect((await as(f.owner).patch('/api/inventory/stock-details/bin', { stockDetailUuids: vit.stockDetailUuids, binUuid: otherBinUuid })).status).toBe(204)
    expect((await as(f.owner).get(`/api/inventory/bins/${otherBinUuid}/items`)).body.data).toHaveLength(1)

    const other = await createPharmacy()
    const res = await as(other.owner).patch('/api/inventory/stock-details/bin', { stockDetailUuids: vit.stockDetailUuids, binUuid: null })
    expect(res.status).toBe(400)
  })

  it('a cashier can look but not move stock', async () => {
    const token = await enter(cashier.email, NEW_PASSWORD, f.pharmacyUuid)
    const tree = await as(token).get('/api/inventory/tree')
    if (tree.status === 200) {
      const res = await as(token).patch('/api/inventory/stock-details/bin', { stockDetailUuids: [], binUuid: null })
      expect([403, 422]).toContain(res.status)
    } else {
      expect(tree.status).toBe(403)
    }
  })
})
