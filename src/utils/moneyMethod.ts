import { PaymentMethod } from '@prisma/client'
import { z } from 'zod'

/** How money changes hands. CREDIT is not one of them: nothing has been paid yet (older records may still carry it). */
export const moneyMethod = z.enum([PaymentMethod.CASH, PaymentMethod.TRANSFER])
