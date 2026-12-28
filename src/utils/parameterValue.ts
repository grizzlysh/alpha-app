import { DataType } from '@prisma/client'
import { IANAZone } from 'luxon'
import { BadRequestException } from '@exceptions/BadRequestException'

/** Rejects values the code reading the parameter couldn't use (e.g. a margin of "abc"). */
export const assertValueMatchesType = (dataType: DataType, value: string): void => {
  if (dataType === DataType.NUMBER || dataType === DataType.PERCENTAGE) {
    const n = Number(value)
    if (!Number.isFinite(n) || n < 0) throw new BadRequestException('Value must be a number of 0 or more')
    if (dataType === DataType.PERCENTAGE && n > 100) throw new BadRequestException('Percentage must be between 0 and 100')
  }
  if (dataType === DataType.BOOLEAN && value !== 'true' && value !== 'false') {
    throw new BadRequestException('Value must be true or false')
  }
}

/** System parameters with a fixed set of values (the client offers them as a drop-down). */
const SYSTEM_PARAMETER_CHOICES: Record<string, readonly string[]> = {
  DEFAULT_LANGUAGE: ['id', 'en'],
  DEFAULT_CURRENCY: ['IDR'],
}

export const assertSystemParameterValue = (key: string, dataType: DataType, value: string): void => {
  assertValueMatchesType(dataType, value)
  const choices = SYSTEM_PARAMETER_CHOICES[key]
  if (choices && !choices.includes(value)) throw new BadRequestException('Value is not one of the available options')
  // A mistyped zone would break document numbers and the daily jobs.
  if (key === 'DEFAULT_TIMEZONE' && !IANAZone.isValidZone(value)) {
    throw new BadRequestException('Value is not one of the available options')
  }
}
