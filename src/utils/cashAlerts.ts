import { CashEntryStatus, CashEntryType, NotificationSeverity, NotificationType, Prisma } from '@prisma/client'
import { DateTime } from 'luxon'
import { prisma } from '@config/db'
import { PERMISSIONS } from '@constants/permissions'
import { getTimezone } from '@utils/generateDocNumbers'

export interface Alert {
  type: NotificationType
  severity: NotificationSeverity
  count: number
  permission: string
  link: string
  data?: Prisma.InputJsonValue
}

/** One notification per alert type per pharmacy per day; a count of zero removes it. Returns how many were written. */
export const saveAlerts = async (pharmacyId: number, dateKey: string, alerts: Alert[]): Promise<number> => {
  const keyOf = (alert: Alert): string => `${alert.type}:${dateKey}`
  const active = alerts.filter((a) => a.count > 0)
  const settled = alerts.filter((a) => a.count === 0)
  if (settled.length) await prisma.notification.deleteMany({ where: { pharmacyId, dedupeKey: { in: settled.map(keyOf) } } })
  for (const alert of active) {
    const dedupeKey = keyOf(alert)
    const fields = {
      severity: alert.severity,
      count: alert.count,
      permission: alert.permission,
      link: alert.link,
      data: alert.data ?? Prisma.JsonNull,
    }
    await prisma.notification.upsert({
      where: { pharmacyId_dedupeKey: { pharmacyId, dedupeKey } },
      create: { pharmacyId, type: alert.type, dedupeKey, ...fields },
      update: fields,
    })
  }
  return active.length
}

/** Regular expenses not recorded yet this month (from their reminder day on), and staff entries awaiting review. */
export const collectCashAlerts = async (pharmacyId: number, now: Date, timezone: string): Promise<Alert[]> => {
  const today = DateTime.fromJSDate(now).setZone(timezone)
  const month = { gte: today.startOf('month').toJSDate(), lte: today.endOf('month').toJSDate() }
  // On the last day of a short month, reminders for the 29th-31st are due too.
  const dueDay = today.day === today.daysInMonth ? 31 : today.day
  const [due, pending] = await Promise.all([
    prisma.cashCategory.findMany({
      where: {
        pharmacyId,
        type: CashEntryType.OUT,
        isActive: true,
        reminderDay: { not: null, lte: dueDay },
        entries: { none: { status: { not: CashEntryStatus.VOID }, occurredAt: month } },
      },
      orderBy: { name: 'asc' },
      select: { name: true },
    }),
    prisma.cashEntry.groupBy({ by: ['type'], where: { pharmacyId, status: CashEntryStatus.PENDING }, _count: { _all: true } }),
  ])
  const reviewTab = pending.some((p) => p.type === CashEntryType.OUT) ? 'expenses' : 'income'
  return [
    {
      type: NotificationType.CASH_EXPENSE_DUE,
      severity: NotificationSeverity.WARNING,
      count: due.length,
      permission: PERMISSIONS.CASH_MANAGE,
      link: '/cash?tab=expenses',
      data: { names: due.map((c) => c.name).join(', ') },
    },
    {
      type: NotificationType.CASH_REVIEW_PENDING,
      severity: NotificationSeverity.INFO,
      count: pending.reduce((sum, p) => sum + p._count._all, 0),
      permission: PERMISSIONS.CASH_MANAGE,
      link: `/cash?tab=${reviewTab}&status=PENDING`,
    },
  ]
}

/** Brings the cash notifications up to date right after an entry or category changes. */
export const refreshCashAlerts = async (pharmacyId: number): Promise<void> => {
  const timezone = await getTimezone()
  const now = new Date()
  const dateKey = DateTime.fromJSDate(now).setZone(timezone).toFormat('yyyyMMdd')
  const alerts = await collectCashAlerts(pharmacyId, now, timezone)
  // Settled: earlier days' copies must not linger in the bell either.
  const settled = alerts.filter((a) => a.count === 0).map((a) => a.type)
  if (settled.length) await prisma.notification.deleteMany({ where: { pharmacyId, type: { in: settled } } })
  await saveAlerts(pharmacyId, dateKey, alerts.filter((a) => a.count > 0))
}
