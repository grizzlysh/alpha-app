/**
 * Brings every barcode in line with the current rules:
 *
 * - Batch barcodes: "2" + the invoice's arrival date (yyMMdd) + that day's
 *   sequence (5 digits) + check digit, see src/utils/generateBarcode.ts.
 *   Any batch whose code is not in that format, or carries another date, gets
 *   a new one, numbered in order of arrival. That covers the old 16-digit codes
 *   (whose first 10 digits were the save time) and the seed's "BC-<batch>" codes.
 * - Medicine barcodes are no longer used: every one is cleared.
 *
 * Labels already stuck on packs carry the old codes and stop scanning: reprint
 * them for the batches still in stock (Stok → Cetak semua label).
 *
 *   npm run barcodes:fix            # dry run: counts and examples, writes nothing
 *   npm run barcodes:fix -- --apply # writes it
 */
// Set before the app's Prisma client loads (imported below), so it logs errors only.
process.env.PRISMA_QUIET = '1'

/* eslint-disable @typescript-eslint/no-require-imports */
const { prisma } = require('@config/db') as typeof import('@config/db')
const { arrivalKey, buildBatchBarcode, highestSequence, isBatchBarcode, nextBatchBarcode } =
  require('@utils/generateBarcode') as typeof import('@utils/generateBarcode')
/* eslint-enable @typescript-eslint/no-require-imports */

const apply = process.argv.includes('--apply')
const EXAMPLES = 10

interface PharmacyCount {
  batches: number
  inStock: number
  medicines: number
}

async function main(): Promise<void> {
  const [batches, medicines] = await Promise.all([
    prisma.stockDetail.findMany({
      select: {
        id: true,
        barcode: true,
        batchNumber: true,
        quantityPieces: true,
        invoiceDetail: { select: { invoice: { select: { receiveDate: true, invoiceDate: true } } } },
        stock: { select: { pharmacy: { select: { name: true } }, medicine: { select: { name: true } } } },
      },
    }),
    prisma.medicine.findMany({
      where: { barcode: { not: null } },
      select: { id: true, name: true, barcode: true, pharmacy: { select: { name: true } } },
    }),
  ])

  const withDay = await Promise.all(
    batches.map(async (b) => {
      const arrival = b.invoiceDetail.invoice.receiveDate ?? b.invoiceDetail.invoice.invoiceDate
      return { ...b, arrival, dayKey: await arrivalKey(arrival) }
    })
  )
  // Oldest arrival first, so the numbers follow the order batches came in.
  const wrong = withDay
    .filter((b) => !isBatchBarcode(b.barcode, b.dayKey))
    .sort((a, b) => a.arrival.getTime() - b.arrival.getTime() || a.id - b.id)

  const perPharmacy = new Map<string, PharmacyCount>()
  const countFor = (name: string): PharmacyCount => {
    const c = perPharmacy.get(name) ?? { batches: 0, inStock: 0, medicines: 0 }
    perPharmacy.set(name, c)
    return c
  }
  for (const b of wrong) {
    const c = countFor(b.stock.pharmacy.name)
    c.batches++
    if (b.quantityPieces > 0) c.inStock++
  }
  for (const m of medicines) countFor(m.pharmacy.name).medicines++

  console.log(`Batches: ${batches.length} in total, ${wrong.length} with a barcode to replace.`)
  console.log(`Medicines with a barcode to clear: ${medicines.length}.`)
  if (wrong.length === 0 && medicines.length === 0) {
    console.log('Nothing to fix.')
    return
  }
  for (const [name, c] of perPharmacy) {
    console.log(`  ${name}: ${c.batches} batch(es), ${c.inStock} still in stock (reprint their labels); ${c.medicines} medicine barcode(s)`)
  }

  if (!apply) {
    // A preview only: the real numbers are drawn from the counter on --apply.
    const next = new Map<string, number>()
    console.log('\nExamples (numbers may shift slightly on --apply):')
    for (const b of wrong.slice(0, EXAMPLES)) {
      const seq = next.get(b.dayKey) ?? (await highestSequence(b.dayKey)) + 1
      next.set(b.dayKey, seq + 1)
      console.log(`  ${b.stock.medicine.name} · batch ${b.batchNumber}: ${b.barcode} -> ${buildBatchBarcode(b.dayKey, seq)}`)
    }
    medicines.slice(0, EXAMPLES).forEach((m) => console.log(`  ${m.name}: medicine barcode ${m.barcode} -> (none)`))
    console.log('\nDry run: nothing written. Run again with -- --apply to write it.')
    return
  }

  const plan: { id: number; to: string }[] = []
  for (const b of wrong) plan.push({ id: b.id, to: await nextBatchBarcode(b.arrival) })

  await prisma.$transaction(
    async (tx) => {
      for (const p of plan) await tx.stockDetail.update({ where: { id: p.id }, data: { barcode: p.to } })
      await tx.medicine.updateMany({ where: { barcode: { not: null } }, data: { barcode: null } })
    },
    { timeout: 10 * 60 * 1000 }
  )
  console.log('\nExamples:')
  plan.slice(0, EXAMPLES).forEach((p, i) => console.log(`  ${wrong[i].stock.medicine.name} · batch ${wrong[i].batchNumber}: ${wrong[i].barcode} -> ${p.to}`))
  console.log(`\nDone: ${plan.length} batch barcode(s) replaced, ${medicines.length} medicine barcode(s) cleared.`)
}

main()
  .catch((err: unknown) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
