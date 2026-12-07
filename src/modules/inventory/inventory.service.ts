import { prisma } from '@config/db'
import { NotFoundException } from '@exceptions/NotFoundException'
import { BadRequestException } from '@exceptions/BadRequestException'
import { audit } from '@utils/audit'
import { RelocateStockInput, UpdateCabinetPositionInput } from './inventory.validation'
import {
  BinItemResponse,
  CabinetNode,
  ExpiryStatus,
  LocateResult,
  LocationRef,
  Rotation,
} from './inventory.interface'

const DEFAULT_EXPIRY_ALERT_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

// Same window the daily expiry alert uses, so the floor plan and the
// notifications agree on what "expiring soon" means.
const getExpiryAlertDays = async (pharmacyId: number): Promise<number> => {
  const param = await prisma.businessParameter.findUnique({
    where: { pharmacyId_key: { pharmacyId, key: 'EXPIRY_ALERT_DAYS' } },
    select: { value: true },
  })
  const days = parseInt(param?.value ?? '')
  return Number.isFinite(days) && days >= 0 ? days : DEFAULT_EXPIRY_ALERT_DAYS
}

const expiryStatusOf = (expiryDate: Date, alertDays: number, now = new Date()): ExpiryStatus => {
  if (expiryDate < now) return 'EXPIRED'
  if (expiryDate.getTime() <= now.getTime() + alertDays * DAY_MS) return 'EXPIRING_SOON'
  return 'OK'
}

const EXPIRY_RANK: Record<ExpiryStatus, number> = { OK: 0, EXPIRING_SOON: 1, EXPIRED: 2 }
const worse = (a: ExpiryStatus, b: ExpiryStatus): ExpiryStatus => (EXPIRY_RANK[b] > EXPIRY_RANK[a] ? b : a)

// One "item" on a shelf is a batch of a medicine: the same batch received on two
// invoices is still one thing on the shelf, so it is shown once.
const batchKey = (d: { stockId: number; batchNumber: string; expiryDate: Date }): string =>
  `${d.stockId}|${d.batchNumber}|${d.expiryDate.toISOString()}`

// ── Tree ─────────────────────────────────────────────────────────────────────

export const getInventoryTree = async (pharmacyId: number): Promise<CabinetNode[]> => {
  const [cabinets, placed, alertDays] = await Promise.all([
    prisma.storageCabinet.findMany({
      where: { pharmacyId, deletedAt: null },
      select: {
        uuid: true,
        name: true,
        code: true,
        status: true,
        posX: true,
        posY: true,
        width: true,
        height: true,
        rotation: true,
        shelves: {
          where: { deletedAt: null },
          select: {
            uuid: true,
            name: true,
            code: true,
            level: true,
            status: true,
            bins: {
              where: { deletedAt: null },
              select: { id: true, uuid: true, name: true, code: true, status: true },
              orderBy: { code: 'asc' },
            },
          },
          orderBy: [{ level: 'asc' }, { name: 'asc' }],
        },
      },
      orderBy: { name: 'asc' },
    }),
    prisma.stockDetail.findMany({
      where: { binId: { not: null }, quantityPieces: { gt: 0 }, stock: { pharmacyId } },
      select: { binId: true, stockId: true, batchNumber: true, expiryDate: true },
    }),
    getExpiryAlertDays(pharmacyId),
  ])

  const now = new Date()
  const perBin = new Map<number, Map<string, ExpiryStatus>>()
  for (const d of placed) {
    const batches = perBin.get(d.binId!) ?? new Map<string, ExpiryStatus>()
    batches.set(batchKey(d), expiryStatusOf(d.expiryDate, alertDays, now))
    perBin.set(d.binId!, batches)
  }

  return cabinets.map((cabinet) => ({
    ...cabinet,
    rotation: cabinet.rotation as Rotation | null,
    shelves: cabinet.shelves.map((shelf) => ({
      ...shelf,
      bins: shelf.bins.map(({ id, ...bin }) => {
        const statuses = [...(perBin.get(id)?.values() ?? [])]
        return {
          ...bin,
          itemCount: statuses.length,
          expiringCount: statuses.filter((s) => s === 'EXPIRING_SOON').length,
          expiredCount: statuses.filter((s) => s === 'EXPIRED').length,
        }
      }),
    })),
  }))
}

// ── Batches, grouped ─────────────────────────────────────────────────────────

const batchSelect = {
  uuid: true,
  stockId: true,
  batchNumber: true,
  barcode: true,
  expiryDate: true,
  quantityPieces: true,
  quantityPerBox: true,
  stock: { select: { medicine: { select: { uuid: true, name: true, unit: true } } } },
  distributor: { select: { uuid: true, name: true } },
} as const

type BatchRow = {
  uuid: string
  stockId: number
  batchNumber: string
  barcode: string
  expiryDate: Date
  quantityPieces: number
  quantityPerBox: number
  stock: { medicine: { uuid: string; name: string; unit: string } }
  distributor: { uuid: string; name: string }
}

const groupBatches = (rows: BatchRow[], alertDays: number): BinItemResponse[] => {
  const now = new Date()
  const groups = new Map<string, BinItemResponse>()
  for (const row of rows) {
    const key = batchKey(row)
    const existing = groups.get(key)
    if (existing) {
      existing.remainingPieces += row.quantityPieces
      existing.stockDetailUuids.push(row.uuid)
      if (!existing.distributors.some((d) => d.uuid === row.distributor.uuid)) {
        existing.distributors.push(row.distributor)
      }
      continue
    }
    groups.set(key, {
      uuid: row.uuid,
      stockDetailUuids: [row.uuid],
      batchNumber: row.batchNumber,
      barcode: row.barcode,
      expiryDate: row.expiryDate,
      expiryStatus: expiryStatusOf(row.expiryDate, alertDays, now),
      remainingPieces: row.quantityPieces,
      quantityPerBox: row.quantityPerBox,
      medicine: row.stock.medicine,
      distributors: [row.distributor],
    })
  }
  return [...groups.values()]
}

export const getBinItems = async (binUuid: string, pharmacyId: number): Promise<BinItemResponse[]> => {
  const bin = await prisma.storageBin.findFirst({
    where: { uuid: binUuid, deletedAt: null, shelf: { cabinet: { pharmacyId } } },
    select: { id: true },
  })
  if (!bin) throw new NotFoundException('Storage bin not found')

  // quantityPieces is the live balance (sales, disposals and returns already
  // move it), so it is the remaining stock as is; sold-out batches are hidden.
  const [rows, alertDays] = await Promise.all([
    prisma.stockDetail.findMany({
      where: { binId: bin.id, quantityPieces: { gt: 0 }, stock: { pharmacyId } },
      select: batchSelect,
      orderBy: [{ expiryDate: 'asc' }, { id: 'asc' }],
    }),
    getExpiryAlertDays(pharmacyId),
  ])
  return groupBatches(rows, alertDays)
}

export const getUnplacedItems = async (pharmacyId: number): Promise<BinItemResponse[]> => {
  const [rows, alertDays] = await Promise.all([
    prisma.stockDetail.findMany({
      where: { binId: null, quantityPieces: { gt: 0 }, stock: { pharmacyId } },
      select: batchSelect,
      orderBy: [{ stock: { medicine: { name: 'asc' } } }, { expiryDate: 'asc' }, { id: 'asc' }],
    }),
    getExpiryAlertDays(pharmacyId),
  ])
  return groupBatches(rows, alertDays)
}

// ── Locate a medicine ────────────────────────────────────────────────────────

const LOCATE_LIMIT = 30

export const locateMedicines = async (search: string, pharmacyId: number): Promise<LocateResult[]> => {
  const [rows, alertDays] = await Promise.all([
    prisma.stockDetail.findMany({
      where: {
        quantityPieces: { gt: 0 },
        stock: { pharmacyId },
        OR: [
          { barcode: search },
          { batchNumber: { equals: search, mode: 'insensitive' } },
          {
            stock: {
              medicine: {
                deletedAt: null,
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { barcode: search },
                  { ingredients: { some: { name: { contains: search, mode: 'insensitive' } } } },
                ],
              },
            },
          },
        ],
      },
      select: {
        expiryDate: true,
        quantityPieces: true,
        stock: { select: { medicine: { select: { uuid: true, name: true, unit: true } } } },
        bin: {
          select: {
            uuid: true, name: true, code: true, deletedAt: true,
            shelf: {
              select: {
                uuid: true, name: true, code: true, deletedAt: true,
                cabinet: { select: { uuid: true, name: true, code: true, deletedAt: true } },
              },
            },
          },
        },
      },
      orderBy: [{ stock: { medicine: { name: 'asc' } } }, { expiryDate: 'asc' }],
    }),
    getExpiryAlertDays(pharmacyId),
  ])

  const now = new Date()
  const results = new Map<string, LocateResult>()
  for (const row of rows) {
    const med = row.stock.medicine
    let result = results.get(med.uuid)
    if (!result) {
      if (results.size >= LOCATE_LIMIT) continue
      result = { medicine: med, totalPieces: 0, unplacedPieces: 0, locations: [] }
      results.set(med.uuid, result)
    }
    result.totalPieces += row.quantityPieces

    const bin = row.bin
    // A bin, shelf or cabinet that was deleted is no place to look for it.
    if (!bin || bin.deletedAt || bin.shelf.deletedAt || bin.shelf.cabinet.deletedAt) {
      result.unplacedPieces += row.quantityPieces
      continue
    }
    const status = expiryStatusOf(row.expiryDate, alertDays, now)
    const location = result.locations.find((l) => l.bin.uuid === bin.uuid)
    if (location) {
      location.pieces += row.quantityPieces
      location.expiryStatus = worse(location.expiryStatus, status)
      continue
    }
    const ref = (n: { uuid: string; name: string; code: string }): LocationRef => ({ uuid: n.uuid, name: n.name, code: n.code })
    result.locations.push({
      cabinet: ref(bin.shelf.cabinet),
      shelf: ref(bin.shelf),
      bin: ref(bin),
      pieces: row.quantityPieces,
      nearestExpiry: row.expiryDate,
      expiryStatus: status,
    })
  }
  return [...results.values()]
}

// ── Move batches to a bin ────────────────────────────────────────────────────

export const relocateStock = async (data: RelocateStockInput, pharmacyId: number, userId: number): Promise<void> => {
  const bin = data.binUuid
    ? await prisma.storageBin.findFirst({
        where: {
          uuid: data.binUuid,
          deletedAt: null,
          shelf: { deletedAt: null, cabinet: { pharmacyId, deletedAt: null } },
        },
        select: { id: true, name: true, code: true, shelf: { select: { name: true, cabinet: { select: { name: true } } } } },
      })
    : null
  if (data.binUuid && !bin) throw new NotFoundException('Storage bin not found')

  const details = await prisma.stockDetail.findMany({
    where: { uuid: { in: data.stockDetailUuids }, stock: { pharmacyId } },
    select: {
      id: true,
      uuid: true,
      batchNumber: true,
      stock: { select: { medicine: { select: { name: true } } } },
      bin: { select: { name: true, code: true, shelf: { select: { name: true, cabinet: { select: { name: true } } } } } },
    },
  })
  if (details.length !== new Set(data.stockDetailUuids).size) {
    throw new BadRequestException('One or more batches not found')
  }

  const where = (b: typeof bin | (typeof details)[number]['bin']): string | null =>
    b ? `${b.shelf.cabinet.name} › ${b.shelf.name} › ${b.name}` : null

  await prisma.$transaction(async (tx) => {
    await tx.stockDetail.updateMany({
      where: { id: { in: details.map((d) => d.id) } },
      data: { binId: bin?.id ?? null, updatedById: userId },
    })
    for (const d of details) {
      const from = where(d.bin)
      const to = where(bin)
      if (from === to) continue
      await audit(tx, {
        action: 'stock.relocate',
        entityType: 'stock_detail',
        entityUuid: d.uuid,
        entityLabel: `${d.stock.medicine.name} · ${d.batchNumber}`,
        changes: { location: { from, to } },
      })
    }
  })
}

// ── Cabinet position ─────────────────────────────────────────────────────────

type CabinetBounds = { left: number; right: number; top: number; bottom: number }

const getCabinetBounds = (
  posX: number,
  posY: number,
  width: number,
  height: number,
  rotation: number
): CabinetBounds => {
  const isSwapped = rotation === 90 || rotation === 270
  const effectiveW = isSwapped ? height : width
  const effectiveH = isSwapped ? width : height
  return { left: posX, right: posX + effectiveW, top: posY, bottom: posY + effectiveH }
}

const boundsOverlap = (a: CabinetBounds, b: CabinetBounds): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

export const updateCabinetPosition = async (
  cabinetUuid: string,
  data: UpdateCabinetPositionInput,
  pharmacyId: number,
  userId: number
): Promise<void> => {
  const cabinet = await prisma.storageCabinet.findFirst({
    where: { uuid: cabinetUuid, pharmacyId, deletedAt: null },
    select: { id: true, width: true, height: true, rotation: true },
  })
  if (!cabinet) throw new NotFoundException('Storage cabinet not found')

  const effectiveWidth = data.width ?? cabinet.width ?? 1
  const effectiveHeight = data.height ?? cabinet.height ?? 1
  const effectiveRotation = data.rotation ?? cabinet.rotation ?? 0

  const newBounds = getCabinetBounds(data.posX, data.posY, effectiveWidth, effectiveHeight, effectiveRotation)

  const otherCabinets = await prisma.storageCabinet.findMany({
    where: { pharmacyId, deletedAt: null, uuid: { not: cabinetUuid }, posX: { not: null } },
    select: { uuid: true, name: true, posX: true, posY: true, width: true, height: true, rotation: true },
  })

  for (const other of otherCabinets) {
    if (other.posX == null || other.posY == null || other.width == null || other.height == null) continue
    const otherBounds = getCabinetBounds(other.posX, other.posY, other.width, other.height, other.rotation ?? 0)
    if (boundsOverlap(newBounds, otherBounds)) {
      throw new BadRequestException(`Cabinet position overlaps with cabinet "${other.name}"`)
    }
  }

  await prisma.storageCabinet.update({
    where: { id: cabinet.id },
    data: {
      posX: data.posX,
      posY: data.posY,
      ...(data.width !== undefined && { width: data.width }),
      ...(data.height !== undefined && { height: data.height }),
      ...(data.rotation !== undefined && { rotation: data.rotation }),
      updatedById: userId,
    },
  })
}
