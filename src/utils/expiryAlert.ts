import { prisma } from '@config/db'

export const EXPIRY_ALERT_DAYS_KEY = 'EXPIRY_ALERT_DAYS'
const DEFAULT_EXPIRY_ALERT_DAYS = 30

/**
 * How many days ahead a batch counts as "expiring soon" (business parameter
 * EXPIRY_ALERT_DAYS). The stock list, floor plan, notifications and the
 * client's batch colours all use this one window.
 */
export const getExpiryAlertDays = async (pharmacyId: number): Promise<number> => {
  const param = await prisma.businessParameter.findUnique({
    where: { pharmacyId_key: { pharmacyId, key: EXPIRY_ALERT_DAYS_KEY } },
    select: { value: true },
  })
  const days = parseInt(param?.value ?? '')
  return Number.isFinite(days) && days >= 0 ? days : DEFAULT_EXPIRY_ALERT_DAYS
}
