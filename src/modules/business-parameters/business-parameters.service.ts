import { MONEY_CHOICES, otherSeparator, ROUNDING_LIMIT_KEY } from '@utils/moneySettings'
import { PharmacyCategory, Prisma } from '@prisma/client'
import { prisma } from '@config/db'
import { audit } from '@utils/audit'
import { MEDICINE_NAME_FORMAT_KEY, NAME_CASES, NAME_DISPLAY_CASE_KEY, PATIENT_CARE_MODE_KEY } from '@constants/defaultCatalog'
import { assertValueMatchesType } from '@utils/parameterValue'
import { isPatientCareMode } from '@utils/patientCare'
import { applyNames, duplicateNames, isMedicineNameFormat, plannedNames } from '@utils/medicineName'
import {
  BusinessParameterQueryInput,
  UpdateBusinessParameterInput,
} from './business-parameters.validation'
import { BusinessParameterResponse } from './business-parameters.interface'
import { NotFoundException } from '@exceptions/NotFoundException'
import { BadRequestException } from '@exceptions/BadRequestException'
import { PaginationMeta } from '@interfaces/common.interface'

// ── Helpers ───────────────────────────────────────────

const businessParameterSelect = {
  uuid: true,
  key: true,
  value: true,
  dataType: true,
  description: true,
  createdAt: true,
  updatedAt: true,
}

const formatResponse = (param: Prisma.BusinessParameterGetPayload<{ select: typeof businessParameterSelect }>): BusinessParameterResponse => ({
  uuid: param.uuid,
  key: param.key,
  value: param.value,
  dataType: param.dataType,
  description: param.description,
  createdAt: param.createdAt,
  updatedAt: param.updatedAt,
})

// ── Services ──────────────────────────────────────────
// Parameters always belong to the pharmacy selected in the token — platform
// admins included — so one pharmacy's settings never leak into another's list.

export const getBusinessParameters = async (
  pharmacyId: number,
  query: BusinessParameterQueryInput
): Promise<{ data: BusinessParameterResponse[]; meta: PaginationMeta }> => {
  const { search, sortBy, sortOrder, page, limit } = query

  const where: Prisma.BusinessParameterWhereInput = {
    pharmacyId,
    ...(search && { key: { contains: search, mode: 'insensitive' as const } }),
  }

  const [params, total] = await prisma.$transaction([
    prisma.businessParameter.findMany({
      where,
      select: businessParameterSelect,
      orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.businessParameter.count({ where }),
  ])

  return {
    data: params.map(formatResponse),
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  }
}

const POS_KEYS = ['PPN_PERCENTAGE_SELL', 'MAX_DISCOUNT_PERCENTAGE', 'RESTRICTED_SALE_LIMIT']

export const getPosParameters = async (pharmacyId: number): Promise<BusinessParameterResponse[]> => {
  const params = await prisma.businessParameter.findMany({
    where: { pharmacyId, key: { in: POS_KEYS } },
    orderBy: { key: 'asc' },
    select: businessParameterSelect,
  })
  return params.map(formatResponse)
}

export const getBusinessParameterByUuid = async (
  uuid: string,
  pharmacyId: number
): Promise<BusinessParameterResponse> => {
  const param = await prisma.businessParameter.findFirst({
    where: { uuid, pharmacyId },
    select: businessParameterSelect,
  })
  if (!param) throw new NotFoundException('Business parameter not found')
  return formatResponse(param)
}

export const updateBusinessParameter = async (
  uuid: string,
  data: UpdateBusinessParameterInput,
  pharmacyId: number,
  userId: number
): Promise<BusinessParameterResponse> => {
  const existing = await prisma.businessParameter.findFirst({
    where: { uuid, pharmacyId },
    select: { id: true, key: true, dataType: true, value: true },
  })
  if (!existing) throw new NotFoundException('Business parameter not found')

  assertValueMatchesType(existing.dataType, data.value)
  if (existing.key === NAME_DISPLAY_CASE_KEY && !(NAME_CASES as readonly string[]).includes(data.value)) {
    throw new BadRequestException('Value must be one of UPPER, TITLE, LOWER, AS_TYPED')
  }
  if (existing.key === PATIENT_CARE_MODE_KEY) {
    if (!isPatientCareMode(data.value)) throw new BadRequestException('PATIENT_CARE_MODE_INVALID')
    const pharmacy = await prisma.pharmacy.findUnique({ where: { id: pharmacyId }, select: { category: true } })
    if (pharmacy?.category !== PharmacyCategory.APOTEK) throw new BadRequestException('PATIENT_CARE_MODE_LOCKED')
  }
  if (existing.key === MEDICINE_NAME_FORMAT_KEY && !isMedicineNameFormat(data.value)) {
    throw new BadRequestException('Value must be one of NAME_STRENGTH_SHAPE, NAME_SHAPE_STRENGTH, NAME_STRENGTH')
  }

  if (MONEY_CHOICES[existing.key] && !MONEY_CHOICES[existing.key].includes(data.value)) {
    throw new BadRequestException(`Value must be one of ${MONEY_CHOICES[existing.key].join(', ')}`)
  }
  if (existing.key === ROUNDING_LIMIT_KEY && Number(data.value) < 0) throw new BadRequestException('PAYMENT_LIMIT_NEGATIVE')

  return prisma.$transaction(async (tx) => {
    const param = await tx.businessParameter.update({
      where: { id: existing.id },
      data: { ...data, updatedById: userId },
      select: businessParameterSelect,
    })
    if (existing.value !== param.value) {
      await audit(tx, {
        action: 'business_parameters.update',
        entityType: 'business_parameter',
        entityUuid: param.uuid,
        entityLabel: param.key,
        pharmacyId,
        changes: { value: { from: existing.value, to: param.value } },
      })
    }

    // Every structured medicine name follows the new format, unless two would end up the same.
    if (existing.key === MEDICINE_NAME_FORMAT_KEY && isMedicineNameFormat(param.value)) {
      const planned = await plannedNames(tx, pharmacyId, param.value)
      const custom = await tx.medicine.findMany({
        where: { pharmacyId, deletedAt: null, isCustomName: true },
        select: { name: true },
      })
      const clashes = duplicateNames([...planned.map((p) => p.next), ...custom.map((c) => c.name)])
      if (clashes.length) {
        throw new BadRequestException(`This format would give several medicines the same name: ${clashes.slice(0, 3).join(', ')}`)
      }
      await applyNames(tx, planned)
    }

    // The thousand and decimal separator can never be the same: the other one follows.
    const other = otherSeparator(existing.key, param.value)
    if (other) {
      await tx.businessParameter.updateMany({ where: { pharmacyId, key: other.key }, data: { value: other.value, updatedById: userId } })
    }

    if (existing.key === 'MARGIN_PERCENTAGE') {
      const margin = Number(param.value)
      await tx.$executeRaw`
        UPDATE inv_stocks
        SET calculated_price = base_price + (base_price * ${margin} / 100),
            updated_at = NOW()
        WHERE pharmacy_id = ${pharmacyId}
      `
    }

    return formatResponse(param)
  })
}
