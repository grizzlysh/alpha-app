export type ExpiryStatus = 'OK' | 'EXPIRING_SOON' | 'EXPIRED'

/** One batch of a medicine in one place; a batch received on several invoices is merged. */
export interface BinItemResponse {
  /** First stock detail of the batch. */
  uuid: string
  /** Every stock detail merged into this batch; moving the batch moves them all. */
  stockDetailUuids: string[]
  batchNumber: string
  barcode: string
  expiryDate: Date
  expiryStatus: ExpiryStatus
  remainingPieces: number
  quantityPerBox: number
  medicine: { uuid: string; name: string; unit: string }
  distributors: { uuid: string; name: string }[]
}

export interface BinNode {
  uuid: string
  name: string
  code: string
  status: string
  /** Batches in stock in this bin. */
  itemCount: number
  expiringCount: number
  expiredCount: number
}

export interface ShelfNode {
  uuid: string
  name: string
  code: string
  level: number | null
  status: string
  bins: BinNode[]
}

export type Rotation = 0 | 90 | 180 | 270

export interface CabinetNode {
  uuid: string
  name: string
  code: string
  status: string
  posX: number | null
  posY: number | null
  width: number | null
  height: number | null
  rotation: Rotation | null
  shelves: ShelfNode[]
}

export interface LocationRef {
  uuid: string
  name: string
  code: string
}

export interface MedicineLocation {
  cabinet: LocationRef
  shelf: LocationRef
  bin: LocationRef
  pieces: number
  nearestExpiry: Date
  /** Worst expiry status of the batches in this bin. */
  expiryStatus: ExpiryStatus
}

export interface LocateResult {
  medicine: { uuid: string; name: string; unit: string }
  totalPieces: number
  /** Stock with no bin yet. */
  unplacedPieces: number
  locations: MedicineLocation[]
}
