import { PrismaClient, Prisma } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

// Tests and one-off scripts (PRISMA_QUIET=1) log errors only.
const quiet = process.env.NODE_ENV === 'test' || process.env.PRISMA_QUIET === '1'
const prismaLogLevels: Prisma.LogLevel[] = quiet ? ['error'] : ['query', 'error', 'warn']

export const prisma: PrismaClient =
  globalForPrisma.prisma ?? new PrismaClient({
    log: prismaLogLevels,
  })

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma
}