import { beforeAll, describe, expect, it } from 'vitest'
import { NEW_PASSWORD, PharmacyFixture, addStaff, as, createPharmacy, futureDate, login, selectPharmacy } from './helpers'

// Lists come back in natural order ("Etalase 2" before "Etalase 10", case side
// by side), sorted and filtered by the server across pages, not page by page.
let f: PharmacyFixture

const names = (rows: { name: string }[]): string[] => rows.map((r) => r.name)

beforeAll(async () => {
  f = await createPharmacy()
})

describe('natural order', () => {
  it('cabinets: numbers in names sort by value, upper and lower case together', async () => {
    for (const [name, code] of [['ETALASE 10', 'E10'], ['ETALASE 2', 'E2'], ['etalase 1', 'E1'], ['ETALASE 11', 'E11']]) {
      expect((await as(f.owner).post('/api/storage/cabinets', { name, code })).status).toBe(201)
    }
    const list = (await as(f.owner).get('/api/storage/cabinets?limit=50')).body.data
    expect(names(list)).toEqual(['etalase 1', 'ETALASE 2', 'ETALASE 10', 'ETALASE 11'])

    const desc = (await as(f.owner).get('/api/storage/cabinets?limit=50&sortBy=name&sortOrder=desc')).body.data
    expect(names(desc)).toEqual(['ETALASE 11', 'ETALASE 10', 'ETALASE 2', 'etalase 1'])
    expect((await as(f.owner).get('/api/storage/cabinets?sortBy=status')).status).toBe(200)
  })
})

describe('stock list', () => {
  const medicines = ['Obat Urut 10', 'Obat Urut 2', 'Obat Urut 1', 'Obat Urut 3']

  beforeAll(async () => {
    const pharmacist = await addStaff(f, 'PHARMACIST')
    await as(f.owner).post('/api/catalog/import', {
      medicines: medicines.map((name) => ({ name, unit: 'Strip', shape: 'Tablet', type: 'Obat Bebas', class: 'Analgesik', ingredients: ['paracetamol'] })),
    })
    await as(f.owner).post('/api/distributors', { name: 'PT Urut Farma', phone: '021777' })
    const rows = medicines.map((medicine, i) => ({
      medicine, batchNumber: `URUT-${i}`, expiryDate: futureDate(2), quantityPieces: 5 + i * 10,
      purchasePrice: 400, sellingPrice: 600, distributor: 'PT Urut Farma',
    }))
    expect((await as(f.owner).post('/api/data-transfer/opening-stock', { signedByUuid: pharmacist.uuid, rows })).body.data.created).toBe(4)
  })

  it('is ordered across pages, not page by page', async () => {
    const page1 = (await as(f.owner).get('/api/stock?search=Obat Urut&limit=2&page=1')).body
    const page2 = (await as(f.owner).get('/api/stock?search=Obat Urut&limit=2&page=2')).body
    const order = [...page1.data, ...page2.data].map((s: { medicine: { name: string } }) => s.medicine.name)
    expect(order).toEqual(['Obat Urut 1', 'Obat Urut 2', 'Obat Urut 3', 'Obat Urut 10'])
    expect(page1.meta.total).toBe(4)

    const byQty = (await as(f.owner).get('/api/stock?search=Obat Urut&limit=50&sortBy=totalPieces&sortOrder=desc')).body.data
    const qty = byQty.map((s: { totalPieces: number }) => s.totalPieces)
    expect(qty).toEqual([...qty].sort((a, b) => b - a))
    for (const sortBy of ['type', 'reorderLevel', 'updatedAt']) {
      expect((await as(f.owner).get(`/api/stock?sortBy=${sortBy}`)).status).toBe(200)
    }
  })

  it('low stock is filtered before paging, so pages are full and the total is right', async () => {
    const stocks = (await as(f.owner).get('/api/stock?search=Obat Urut&limit=50')).body.data
    // Reorder level 20: the stocks of 5 and 15 pieces are low.
    for (const s of stocks) {
      expect((await as(f.owner).patch(`/api/stock/${s.uuid}/reorder-level`, { reorderLevel: 20 })).status).toBe(200)
    }
    const low = (await as(f.owner).get('/api/stock?search=Obat Urut&isLowStock=true&limit=1')).body
    expect(low.meta.total).toBe(2)
    expect(low.data).toHaveLength(1)
    expect(low.data[0].totalPieces).toBeLessThanOrEqual(20)
  })
})

describe('a removed placement', () => {
  it('no longer lists or opens the pharmacy', async () => {
    const cashier = await addStaff(f, 'CASHIER')
    const listed = async (): Promise<string[]> => {
      const token = await login(cashier.email, NEW_PASSWORD)
      const me = await as(token).get('/api/auth/me')
      return me.body.data.user.accessiblePharmacies.map((p: { uuid: string }) => p.uuid)
    }
    expect(await listed()).toContain(f.pharmacyUuid)

    // Placements come grouped by pharmacy, each with its tenures (latest first).
    const groups = (await as(f.adminToken).get(`/api/users/${cashier.uuid}/placements`)).body.data
    const placement = groups.find((g: { pharmacy: { uuid: string } }) => g.pharmacy.uuid === f.pharmacyUuid).tenures[0]
    expect((await as(f.adminToken).delete(`/api/users/${cashier.uuid}/placements/${placement.uuid}`)).status).toBe(204)

    expect(await listed()).not.toContain(f.pharmacyUuid)
    const token = await login(cashier.email, NEW_PASSWORD)
    expect((await selectPharmacy(token, f.pharmacyUuid)).status).toBe(403)
  })
})
