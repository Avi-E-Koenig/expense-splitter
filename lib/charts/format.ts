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
import { formatterCache } from '@/lib/money/formatter-cache'
import { niceTicks } from './scale'
import { naturalPeriod, type Granularity, type TimeBucket } from './shape'

const LOCALE = 'en-US'

/** Exact amount, e.g. "$1,234.56" or "¥84,000". */
export function money(
  minor: bigint,
  currency: CurrencyCode,
  locale: string = LOCALE,
): string {
  return formatMoney(minor, currency, locale)
}

const centerCompact = formatterCache<Intl.NumberFormat>()

/**
 * A total short enough for the donut's hole: exact up to 9 characters
 * ("$1,601.74"), otherwise compact ("$10T"). The exact figure is always
 * in the caption and legend.
 */
export function centerMoney(
  minor: bigint,
  currency: CurrencyCode,
  locale: string = LOCALE,
): string {
  const exact = money(minor, currency, locale)
  if (exact.length <= 9) return exact
  const format = centerCompact.get(
    locale,
    currency,
    () =>
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        notation: 'compact',
        maximumSignificantDigits: 3,
      }),
  )
  return format.format(toMajor(minor, currency))
}

/** Major units as a float, for geometry only. */
export function toMajor(minor: bigint, currency: CurrencyCode): number {
  return Number(minor) / 10 ** minorUnits(currency)
}

/** One minor unit in major units: 0.01 for USD, 1 for JPY, 0.001 for KWD. */
export function minorStep(currency: CurrencyCode): number {
  return 10 ** -minorUnits(currency)
}

// en-US compact units, as Intl picks them for a value's magnitude.
const COMPACT = [1e12, 1e9, 1e6, 1e3]

/** Decimals that show a 1/2/5 × 10ⁿ step exactly: 0.5 → 1, 0.02 → 2, 500 → 0. */
const decimalsFor = (step: number) =>
  Math.max(0, -Math.floor(Math.log10(step) + 1e-9))

/**
 * A short axis label in major units ("$1.5K", "$0.05"), with just enough
 * decimals that neighbouring ticks `step` apart never read the same in
 * en-US's thousands-based units. Other locales group differently (en-IN:
 * lakh, 1e5; ja-JP: 万, 1e4), so `extra` adds compact decimals on top;
 * moneyAxis raises it until the labels differ.
 */
export function axisMoney(
  major: number,
  currency: CurrencyCode,
  step: number,
  locale: string = LOCALE,
  extra = 0,
): string {
  const unit = COMPACT.find((u) => Math.abs(major) >= u) ?? 1
  const digits =
    unit === 1
      ? Math.min(minorUnits(currency), decimalsFor(step))
      : Math.min(MAX_FRACTION_DIGITS, decimalsFor(step / unit) + extra)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    notation: unit === 1 ? 'standard' : 'compact',
    minimumFractionDigits: unit === 1 ? digits : 0,
    maximumFractionDigits: digits,
  }).format(major)
}

/** Intl's limit on fraction digits. */
const MAX_FRACTION_DIGITS = 20

const allDifferent = (labels: string[]) =>
  new Set(labels).size === labels.length

/**
 * A money axis from zero: ticks never closer than one minor unit (no
 * "$0.005" or "¥0.5"), each with a label.
 */
export function moneyAxis(
  maxMajor: number,
  currency: CurrencyCode,
  count = 4,
  locale: string = LOCALE,
): { ticks: number[]; labels: string[] } {
  const ticks = niceTicks(0, Math.max(0, maxMajor), count, minorStep(currency))
  const step = ticks[1] - ticks[0]
  // The locale's compact units may be coarser than en-US's at this
  // magnitude ($1L for both 100,000 and 120,000 in en-IN): add decimals
  // until neighbouring labels differ.
  let labels: string[] = []
  for (let extra = 0; extra <= MAX_FRACTION_DIGITS; extra++) {
    labels = ticks.map((t) => axisMoney(t, currency, step, locale, extra))
    if (allDifferent(labels)) break
  }
  return { ticks, labels }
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
const shortMonthYear = utc({ month: 'short', year: '2-digit' })

const date = (day: string) => new Date(`${day}T00:00:00Z`)

/**
 * A range of calendar days: "Mar 4 – 10, 2024", "Feb 26 – Mar 3, 2024",
 * "Dec 30, 2024 – Jan 5, 2025". The spaces around the dash are always
 * thin (U+2009): Node's ICU puts thin spaces there and Chrome's plain
 * ones, so text rendered on the server and hydrated in Chrome differed
 * (React #418, #176). Locale and time zone are already fixed.
 */
export function dayRange(from: string, to: string): string {
  return fullDay
    .formatRange(date(from), date(to))
    .replace(/[ \u2009\u202f]–[ \u2009\u202f]/, '\u2009–\u2009')
}

const yearOf = (day: string) => date(day).getUTCFullYear()
const quarterOf = (day: string) => Math.floor(date(day).getUTCMonth() / 3) + 1

/** The bucket covers its whole natural period (not clipped by a range). */
function isWhole(bucket: TimeBucket, granularity: Granularity): boolean {
  const natural = naturalPeriod(bucket.start, granularity)
  return natural.start === bucket.start && natural.end === bucket.end
}

/**
 * The full name of a period: "Mar 4, 2024", "Mar 4 – 10, 2024", "March
 * 2024", "Q1 2024", "2024", "2020 – 2029", "1901 – 2000". A period clipped
 * by a filter range reads as its real days ("Mar 20 – 31, 2024"), never
 * as the whole period.
 */
export function periodLabel(bucket: TimeBucket, granularity: Granularity) {
  if (granularity === 'day') return fullDay.format(date(bucket.start))
  if (granularity === 'week' || !isWhole(bucket, granularity)) {
    return dayRange(bucket.start, bucket.end)
  }
  const year = yearOf(bucket.start)
  switch (granularity) {
    case 'month':
      return monthYear.format(date(bucket.start))
    case 'quarter':
      return `Q${quarterOf(bucket.start)} ${year}`
    case 'year':
      return String(year)
    default:
      return `${year} – ${yearOf(bucket.end)}`
  }
}

/** A short axis tick: "Mar 4", "Mar 24", "Q1 2024", "2024", "1990s". */
export function periodTick(bucket: TimeBucket, granularity: Granularity) {
  const year = yearOf(bucket.start)
  switch (granularity) {
    case 'day':
    case 'week':
      return shortDay.format(date(bucket.start))
    case 'month':
      return shortMonthYear.format(date(bucket.start))
    case 'quarter':
      return `Q${quarterOf(bucket.start)} ${year}`
    case 'year':
      return String(year)
    default:
      return `${year}s`
  }
}

/** "1 expense", "3 expenses". */
export function expenseCount(count: number): string {
  return `${count} ${count === 1 ? 'expense' : 'expenses'}`
}

/**
 * Member names short enough for the bar chart's label column, and always
 * distinct, so a PNG, which has no tooltips, still tells members apart.
 * A label only one member would get is kept, and reserved. Members whose
 * labels collide (names cut to the same prefix, or the same name) are
 * numbered, each taking the next number whose label is still free
 * ("Maximiliana… 1", "… 2"), so a member literally named "Maximiliana… 1"
 * keeps that and the others skip it. The full names go into the export's
 * key.
 */
export function memberLabels(names: readonly string[], max = 14): string[] {
  const cut = (name: string, room: number) => {
    const chars = [...name]
    return chars.length > room ? `${chars.slice(0, room - 1).join('')}…` : name
  }
  const plain = names.map((name) => cut(name, max))
  const uses = new Map<string, number>()
  for (const label of plain) uses.set(label, (uses.get(label) ?? 0) + 1)

  const taken = new Set(plain.filter((label) => uses.get(label) === 1))
  // The next number to try for each colliding label.
  const next = new Map<string, number>()
  return names.map((name, i) => {
    if (uses.get(plain[i]) === 1) return plain[i]
    let n = next.get(plain[i]) ?? 1
    let label: string
    do {
      const suffix = ` ${n++}`
      label = `${cut(name, max - [...suffix].length)}${suffix}`
    } while (taken.has(label))
    next.set(plain[i], n)
    taken.add(label)
    return label
  })
}
