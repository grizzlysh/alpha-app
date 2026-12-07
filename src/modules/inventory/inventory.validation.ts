import { z } from 'zod'

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- source of the Rotation type below
const rotationValues = [0, 90, 180, 270] as const

export const updateCabinetPositionSchema = z.object({
  posX: z.number(),
  posY: z.number(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
})

export const locateQuerySchema = z.object({
  search: z.string().trim().min(2, { message: 'Type at least 2 characters' }).max(100),
})

export const relocateStockSchema = z.object({
  stockDetailUuids: z.array(z.uuid()).min(1).max(200),
  /** null takes the batches off any bin. */
  binUuid: z.uuid().nullable(),
})

export type Rotation = typeof rotationValues[number]

export type UpdateCabinetPositionInput = z.infer<typeof updateCabinetPositionSchema>
export type LocateQueryInput = z.infer<typeof locateQuerySchema>
export type RelocateStockInput = z.infer<typeof relocateStockSchema>
