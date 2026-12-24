import { DateTime } from 'luxon'
import { prisma } from '@config/db'
import { getTimezone, nextDailySequence } from '@utils/generateDocNumbers'

/**
 * Batch barcodes are in-store EAN-13 codes:
 *
 *   2 261224 00001 7
 *   │ │      │     └ check digit
 *   │ │      └ sequence of that arrival day (00001, 00002, ...)
 *   │ └ the invoice's arrival date (yyMMdd)
 *   └ GS1 prefix reserved for use inside a shop
 *
 * Barcodes are unique across all pharmacies, so the day's sequence is shared
 * by all of them (one counter in sys_doc_sequences under pharmacy 0).
 */
export const BATCH_BARCODE_PATTERN = /^2(\d{6})(\d{5})(\d)$/

const SEQUENCE_PHARMACY = 0
const SEQUENCE_TYPE = 'BATCH_BARCODE'
const MAX_PER_DAY = 99_999

function eanCheckDigit(first12: string): number {
  const sum = [...first12].reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10
}

/** The yyMMdd of a day in the pharmacy timezone. */
export async function arrivalKey(date: Date): Promise<string> {
  return DateTime.fromJSDate(date).setZone(await getTimezone()).toFormat('yyMMdd')
}

/** The code for an arrival day (yyMMdd) and sequence number. */
export function buildBatchBarcode(dayKey: string, sequence: number): string {
  const body = `2${dayKey}${String(sequence).padStart(5, '0')}`
  return body + eanCheckDigit(body)
}

/**
 * True for a code in the batch format: valid check digit, a real date, and,
 * when `dayKey` is given, that arrival day.
 */
export function isBatchBarcode(code: string, dayKey?: string): boolean {
  const m = BATCH_BARCODE_PATTERN.exec(code)
  if (!m || eanCheckDigit(code.slice(0, 12)) !== Number(m[3]) || Number(m[2]) === 0) return false
  if (!DateTime.fromFormat(m[1], 'yyMMdd').isValid) return false
  return dayKey === undefined || m[1] === dayKey
}

/** The highest sequence already used on that day, so the counter starts after it. */
export async function highestSequence(dayKey: string): Promise<number> {
  // Only 13-digit codes of that day count (an old 16-digit code may start alike).
  const rows = await prisma.$queryRaw<{ max: number | null }[]>`
    SELECT MAX(SUBSTRING("barcode", 8, 5)::int) AS "max"
    FROM "inv_stock_details"
    WHERE "barcode" ~ ${`^2${dayKey}[0-9]{6}$`}
  `
  return Number(rows[0]?.max ?? 0)
}

/**
 * The next free barcode for a batch that arrived on `arrival` (the invoice's
 * receive date). A code already taken (e.g. stored before the counter
 * existed) is skipped.
 */
export async function nextBatchBarcode(arrival: Date): Promise<string> {
  const dayKey = await arrivalKey(arrival)
  for (let attempt = 0; attempt < 20; attempt++) {
    const seq = await nextDailySequence(SEQUENCE_PHARMACY, SEQUENCE_TYPE, dayKey, (await highestSequence(dayKey)) + 1)
    if (seq > MAX_PER_DAY) throw new Error(`No batch barcodes left for ${dayKey}`)
    const code = buildBatchBarcode(dayKey, seq)
    if (!(await prisma.stockDetail.findUnique({ where: { barcode: code }, select: { id: true } }))) return code
  }
  throw new Error('Could not generate a unique batch barcode')
}
