/**
 * Chart text: axis ticks, periods, percentages, and the one place a money
 * bigint becomes a number (to place a mark). Exact amounts for labels,
 * tooltips and tables go through formatMoney, never through a number.
 *
 * en-US like the dashboard (lib/dashboard/present.ts): the page renders on
 * the server, and per-visitor locales come with settings (#27).
 */
import { minorUnits, type CurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import type { Granularity, TimeBucket } from './shape'

const LOCALE = 'en-US'

/** Exact amount, e.g. "$1,234.56" or "¥84,000". */
export function money(minor: bigint, currency: CurrencyCode): string {
  return formatMoney(minor, currency, LOCALE)
}

/** Major units as a float, for geometry only. */
export function toMajor(minor: bigint, currency: CurrencyCode): number {
  return Number(minor) / 10 ** minorUnits(currency)
}

const compact = new Map<CurrencyCode, Intl.NumberFormat>()

/** A short axis label in major units: 1500 → "$1.5K". */
export function axisMoney(major: number, currency: CurrencyCode): string {
  let format = compact.get(currency)
  if (!format) {
    format = new Intl.NumberFormat(LOCALE, {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    compact.set(currency, format)
  }
  return format.format(major)
}

/** 0.3333 → "33.3%", 0.0004 → "<0.1%", 0 → "0%". */
export function percent(fraction: number): string {
  if (fraction === 0) return '0%'
  if (fraction < 0.001) return '<0.1%'
  return `${(Math.round(fraction * 1000) / 10).toString()}%`
}

const utc = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: 'UTC' })
const fullDay = utc({ month: 'short', day: 'numeric', year: 'numeric' })
const shortDay = utc({ month: 'short', day: 'numeric' })
const monthYear = utc({ month: 'long', year: 'numeric' })
const shortMonth = utc({ month: 'short' })

const date = (day: string) => new Date(`${day}T00:00:00Z`)

/** The full name of a period: "Mar 4, 2024", "Mar 4 – 10, 2024", "March 2024". */
export function periodLabel(bucket: TimeBucket, granularity: Granularity) {
  if (granularity === 'day') return fullDay.format(date(bucket.start))
  if (granularity === 'month') return monthYear.format(date(bucket.start))
  return fullDay.formatRange(date(bucket.start), date(bucket.end))
}

/** A short axis tick for a period: "Mar 4" or "Mar". */
export function periodTick(bucket: TimeBucket, granularity: Granularity) {
  return (granularity === 'month' ? shortMonth : shortDay).format(
    date(bucket.start),
  )
}

/** "1 expense", "3 expenses". */
export function expenseCount(count: number): string {
  return `${count} ${count === 1 ? 'expense' : 'expenses'}`
}
