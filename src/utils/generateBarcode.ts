import { randomInt } from 'crypto'

/**
 * Batch barcodes are in-store EAN-13 codes: "2" (the GS1 prefix reserved for
 * use inside a shop), 11 random digits, then the check digit. Every digit but
 * the first is random, so two batches saved together never look alike.
 */
export const BATCH_BARCODE_PATTERN = /^2\d{12}$/

function eanCheckDigit(first12: string): number {
  const sum = [...first12].reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10
}

/** True for a code in the batch format with a valid check digit. */
export function isBatchBarcode(code: string): boolean {
  return BATCH_BARCODE_PATTERN.test(code) && eanCheckDigit(code.slice(0, 12)) === Number(code[12])
}

/** A new batch code. Not checked against the database: use uniqueBatchBarcode to store one. */
export function generateBarcode(): string {
  const body = '2' + Array.from({ length: 11 }, () => randomInt(10)).join('')
  return body + eanCheckDigit(body)
}

/** Anything that can look up a batch by barcode: the Prisma client or a transaction. */
interface BarcodeLookup {
  stockDetail: { findUnique: (args: { where: { barcode: string }; select: { id: true } }) => Promise<{ id: number } | null> }
}

/**
 * A batch code no batch uses yet, excluding `taken` (codes handed out earlier
 * in the same transaction). 10^11 codes make a retry rare; 10 failures in a row
 * means something is wrong, so it throws instead of looping.
 */
export async function uniqueBatchBarcode(db: BarcodeLookup, taken: Set<string> = new Set()): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = generateBarcode()
    if (taken.has(code)) continue
    if (!(await db.stockDetail.findUnique({ where: { barcode: code }, select: { id: true } }))) {
      taken.add(code)
      return code
    }
  }
  throw new Error('Could not generate a unique batch barcode')
}
