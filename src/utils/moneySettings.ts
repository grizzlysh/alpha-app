import { Prisma } from '@prisma/client'
import { prisma } from '@config/db'

type Db = Prisma.TransactionClient | typeof prisma

export const THOUSAND_SEPARATOR_KEY = 'CURRENCY_THOUSAND_SEPARATOR'
export const DECIMAL_SEPARATOR_KEY = 'CURRENCY_DECIMAL_SEPARATOR'
export const DECIMAL_DIGITS_KEY = 'CURRENCY_DECIMAL_DIGITS'
export const ROUNDING_LIMIT_KEY = 'PAYMENT_ROUNDING_LIMIT'

/** The values each money setting accepts. */
export const MONEY_CHOICES: Record<string, readonly string[]> = {
  [THOUSAND_SEPARATOR_KEY]: ['DOT', 'COMMA'],
  [DECIMAL_SEPARATOR_KEY]: ['COMMA', 'DOT'],
  [DECIMAL_DIGITS_KEY]: ['0', '1', '2'],
}

/** The separator setting that has to change along: the two can never be the same. */
export const otherSeparator = (key: string, value: string): { key: string; value: string } | null => {
  if (key !== THOUSAND_SEPARATOR_KEY && key !== DECIMAL_SEPARATOR_KEY) return null
  return {
    key: key === THOUSAND_SEPARATOR_KEY ? DECIMAL_SEPARATOR_KEY : THOUSAND_SEPARATOR_KEY,
    value: value === 'DOT' ? 'COMMA' : 'DOT',
  }
}

export interface MoneySettings {
  thousandSeparator: 'DOT' | 'COMMA'
  decimalDigits: number
  /** Largest payment rounding in rupiah (PAYMENT_ROUNDING_LIMIT). */
  roundingLimit: number
}

const DEFAULT_ROUNDING_LIMIT = 10_000

export const getMoneySettings = async (pharmacyId: number, db: Db = prisma): Promise<MoneySettings> => {
  const rows = await db.businessParameter.findMany({
    where: { pharmacyId, key: { in: [THOUSAND_SEPARATOR_KEY, DECIMAL_DIGITS_KEY, ROUNDING_LIMIT_KEY] } },
    select: { key: true, value: true },
  })
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, string | undefined>
  const digits = v[DECIMAL_DIGITS_KEY]
  const limit = Number(v[ROUNDING_LIMIT_KEY] ?? DEFAULT_ROUNDING_LIMIT)
  return {
    thousandSeparator: v[THOUSAND_SEPARATOR_KEY] === 'COMMA' ? 'COMMA' : 'DOT',
    decimalDigits: digits && MONEY_CHOICES[DECIMAL_DIGITS_KEY].includes(digits) ? Number(digits) : 0,
    roundingLimit: Number.isFinite(limit) && limit >= 0 ? limit : DEFAULT_ROUNDING_LIMIT,
  }
}
