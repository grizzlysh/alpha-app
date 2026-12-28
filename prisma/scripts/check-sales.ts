/**
 * Looks for sales touched by two till bugs fixed together with the cash book.
 * Reads only; it never changes anything.
 *
 * - PPN: the till showed cashiers a total without PPN while the sale was
 *   recorded with it, so the money taken may be short by the PPN. Not possible
 *   where the selling PPN is 0% (prices already include it).
 * - Down payments on credit sales were typed at the till but never sent to the
 *   server, so the amounts cannot be recovered here. Listed are the credit
 *   sales still without any payment: if one had a down payment, add it from
 *   Riwayat Penjualan → detail → Tambah pembayaran, on the date it was paid.
 *
 *   npm run sales:check
 */
// Set before the app's Prisma client loads (imported below), so it logs errors only.
process.env.PRISMA_QUIET = '1'

/* eslint-disable @typescript-eslint/no-require-imports */
const { prisma } = require('@config/db') as typeof import('@config/db')
/* eslint-enable @typescript-eslint/no-require-imports */

const FIXED_BY = '20261228090000_cash_book'
const EXAMPLES = 50

const rupiah = (n: unknown): string => `Rp ${Math.round(Number(n ?? 0)).toLocaleString('id-ID')}`
const day = (d: Date): string => d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' })

/** Sales after this moment were made with the fixed version. */
async function fixedAt(): Promise<Date> {
  const rows = await prisma.$queryRaw<{ finished_at: Date | null }[]>`
    SELECT finished_at FROM _prisma_migrations WHERE migration_name = ${FIXED_BY} AND finished_at IS NOT NULL
  `
  return rows[0]?.finished_at ?? new Date()
}

async function main(): Promise<void> {
  const until = await fixedAt()
  const pharmacies = await prisma.pharmacy.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } })

  for (const { id: pharmacyId, name } of pharmacies) {
    const [ppn, cashiers] = await Promise.all([
      prisma.businessParameter.findFirst({ where: { pharmacyId, key: 'PPN_PERCENTAGE_SELL' }, select: { value: true } }),
      prisma.placement.findMany({ where: { pharmacyId, role: { type: 'CASHIER' } }, select: { userId: true } }),
    ])
    const before = { pharmacyId, deletedAt: null, status: 'COMPLETED' as const, soldAt: { lt: until } }
    const [short, credits] = await Promise.all([
      prisma.sale.aggregate({
        where: { ...before, ppnAmount: { gt: 0 }, createdById: { in: cashiers.map((c) => c.userId) } },
        _count: { _all: true },
        _sum: { ppnAmount: true },
        _min: { soldAt: true },
        _max: { soldAt: true },
      }),
      prisma.sale.findMany({
        where: { ...before, saleType: 'CREDIT', payment: { history: { none: {} } } },
        orderBy: { soldAt: 'asc' },
        select: { saleNumber: true, soldAt: true, grandTotal: true, customer: { select: { name: true } } },
      }),
    ])

    console.log(`\n${name} (PPN jual sekarang ${ppn?.value ?? '0'}%)`)
    if (short._count._all === 0) {
      console.log('  PPN: aman, tidak ada penjualan kasir yang terdampak.')
    } else {
      console.log(`  PPN: ${short._count._all} penjualan oleh kasir, ${day(short._min.soldAt!)} - ${day(short._max.soldAt!)}.`)
      console.log(`       Uang yang diterima bisa kurang sampai ${rupiah(short._sum.ppnAmount)} dari catatan.`)
    }
    if (credits.length === 0) {
      console.log('  DP: aman, tidak ada penjualan kredit yang belum ada pembayarannya.')
      continue
    }
    console.log(`  DP: ${credits.length} penjualan kredit belum ada pembayaran tercatat. Cek apakah dulu ada DP:`)
    for (const s of credits.slice(0, EXAMPLES)) {
      console.log(`    ${s.saleNumber} · ${day(s.soldAt)} · ${s.customer?.name ?? '-'} · ${rupiah(s.grandTotal)}`)
    }
    if (credits.length > EXAMPLES) console.log(`    ... dan ${credits.length - EXAMPLES} lainnya`)
  }
  console.log('\nHanya mengecek, tidak ada data yang diubah.')
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
