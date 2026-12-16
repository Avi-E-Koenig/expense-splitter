/**
 * Ledger rows → chart data. Pure: no React, no Supabase.
 *
 * Charts count expenses only: a settlement moves money between members and
 * is not spending (spec #1, story 122). Every sum is bigint in group minor
 * units, so a chart's numbers match the ledger's to the cent; only the
 * `fraction` fields are floats, for geometry.
 */
import type {
  ChartActivity,
  ChartExpense,
  ChartFilters,
  ChartMember,
} from './types'

// ------------------------------------------------------------ filtering

/** The expenses the active filters keep, settlements dropped. */
export function chartExpenses(
  items: readonly ChartActivity[],
  filters: ChartFilters = {},
): ChartExpense[] {
  const { from, to, categories, memberIds, memberRole = 'any' } = filters
  const categorySet = categories?.length ? new Set(categories) : null
  const memberSet = memberIds?.length ? new Set(memberIds) : null
  return items.filter(
    (item): item is ChartExpense =>
      item.kind === 'expense' &&
      (!from || item.occurredOn >= from) &&
      (!to || item.occurredOn <= to) &&
      (!categorySet || categorySet.has(item.category.name)) &&
      (!memberSet ||
        (memberRole !== 'participant' && memberSet.has(item.payerId)) ||
        (memberRole !== 'payer' &&
          item.splits.some((s) => memberSet.has(s.memberId)))),
  )
}

// ------------------------------------------------------- spending over time

export type Granularity =
  'day' | 'week' | 'month' | 'quarter' | 'year' | 'decade' | 'century'

export interface TimeBucket {
  /** First day, inclusive, "YYYY-MM-DD"; never before an explicit range. */
  start: string
  /** Last day, inclusive; never after an explicit range. */
  end: string
  total: bigint
  count: number
}

export interface SpendingSeries {
  granularity: Granularity
  buckets: TimeBucket[]
}

const DAY_MS = 86_400_000
/** The earliest date an expense can have (save_expense). */
const FIRST_DAY = '0001-01-01'
const toDate = (day: string) => new Date(`${day}T00:00:00Z`)
const toDay = (date: Date) => date.toISOString().slice(0, 10)

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS)
}

/**
 * Most periods a chart shows past the day and week views. Expense dates
 * run from 0001-01-01 to tomorrow (save_expense), so a group can span
 * ~2,000 years; the period grows until it fits: ~2,000 years is 21
 * centuries, not 24,000 months.
 */
export const MAX_BUCKETS = 40

// Periods of whole months, in months; a period's index counts from year 0.
const MONTHS: Record<Exclude<Granularity, 'day' | 'week'>, number> = {
  month: 1,
  quarter: 3,
  year: 12,
  decade: 120,
  century: 1200,
}

const monthIndex = (date: Date) =>
  date.getUTCFullYear() * 12 + date.getUTCMonth()

/** Up to a month by day, up to 26 weeks by week, then the finest of month,
 * quarter, year, decade or century that fits in MAX_BUCKETS. */
function granularityFor(first: Date, last: Date, days: number): Granularity {
  if (days <= 31) return 'day'
  if (days <= 26 * 7) return 'week'
  const units = Object.keys(MONTHS) as (keyof typeof MONTHS)[]
  return (
    units.find((unit) => {
      const size = MONTHS[unit]
      const count =
        Math.floor(monthIndex(last) / size) -
        Math.floor(monthIndex(first) / size) +
        1
      return count <= MAX_BUCKETS
    }) ?? 'century'
  )
}

/**
 * The first of a month, any year. Date.UTC maps years 0–99 to 1900–1999,
 * so the year is set separately.
 */
function monthStart(year: number, month: number): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, month, 1)
  return date
}

function bucketStart(date: Date, granularity: Granularity): Date {
  if (granularity === 'day') return date
  if (granularity === 'week') {
    // getUTCDay: Sunday 0. Weeks start on Monday (ISO 8601).
    return addDays(date, -((date.getUTCDay() + 6) % 7))
  }
  const size = MONTHS[granularity]
  const index = Math.floor(monthIndex(date) / size) * size
  return monthStart(Math.floor(index / 12), index % 12)
}

function nextStart(start: Date, granularity: Granularity): Date {
  if (granularity === 'day') return addDays(start, 1)
  if (granularity === 'week') return addDays(start, 7)
  return monthStart(
    start.getUTCFullYear(),
    start.getUTCMonth() + MONTHS[granularity],
  )
}

/** The whole period, unclipped, that `day` falls in. */
export function naturalPeriod(
  day: string,
  granularity: Granularity,
): { start: string; end: string } {
  const start = bucketStart(toDate(day), granularity)
  return {
    start: toDay(start),
    end: toDay(addDays(nextStart(start, granularity), -1)),
  }
}

/**
 * Spending per period (day … century) across the range, with empty periods as
 * zero so the line doesn't skip them. The range is the filter's dates when
 * given, otherwise the first to the last expense.
 */
export function spendingOverTime(
  expenses: readonly ChartExpense[],
  range: Pick<ChartFilters, 'from' | 'to'> = {},
): SpendingSeries {
  // Nothing matched: no series, so the chart shows its empty message
  // instead of a zero line across an explicit range.
  if (expenses.length === 0) return { granularity: 'day', buckets: [] }
  const days = expenses.map((e) => e.occurredOn).sort()
  const from = range.from ?? days[0]
  const to = range.to ?? days.at(-1)
  if (!from || !to || from > to) return { granularity: 'day', buckets: [] }

  const first = toDate(from)
  const last = toDate(to)
  const span = Math.round((last.getTime() - first.getTime()) / DAY_MS) + 1
  const granularity = granularityFor(first, last, span)

  const buckets: TimeBucket[] = []
  // Keyed by the period's natural start. An explicit range clips the first
  // and last buckets, so their labels never claim days outside it.
  // The earliest valid date clips a decade or century that would start in
  // year 0.
  const clipFrom = range.from ?? FIRST_DAY
  const clipTo = range.to ?? '9999-12-31'
  const index = new Map<string, TimeBucket>()
  for (
    let start = bucketStart(first, granularity);
    start <= last;
    start = nextStart(start, granularity)
  ) {
    const naturalStart = toDay(start)
    const naturalEnd = toDay(addDays(nextStart(start, granularity), -1))
    const bucket: TimeBucket = {
      start: naturalStart < clipFrom ? clipFrom : naturalStart,
      end: naturalEnd > clipTo ? clipTo : naturalEnd,
      total: 0n,
      count: 0,
    }
    buckets.push(bucket)
    index.set(naturalStart, bucket)
  }

  for (const expense of expenses) {
    // An explicit range can start or end mid-week or mid-month: judge each
    // expense by the inclusive bounds, not by whether its bucket exists.
    if (expense.occurredOn < from || expense.occurredOn > to) continue
    const key = toDay(bucketStart(toDate(expense.occurredOn), granularity))
    const bucket = index.get(key)
    if (!bucket) continue
    bucket.total += expense.groupAmount
    bucket.count += 1
  }
  return { granularity, buckets }
}

// ---------------------------------------------------------- by category

export interface CategorySlice {
  /** Stable and unique: a real category named "Other" never collides with
   * the folded tail. */
  key: string
  /** Display name; the folded tail reads "Other (3 categories)". */
  name: string
  icon: string
  total: bigint
  count: number
  /** total / all, for geometry only; 0 when everything is zero. */
  fraction: number
  /** The folded tail: every category past the limit. */
  isOther: boolean
}

export interface CategoryBreakdown {
  total: bigint
  /** Distinct categories, counting each one folded into "Other". */
  categories: number
  slices: CategorySlice[]
}

/** The folded tail's key; no real category's key can equal it. */
export const OTHER_KEY = 'aggregate:other'

/** Seven named slices plus "Other": the eight categorical colour slots. */
export const CATEGORY_LIMIT = 7

/**
 * part / whole as a float, never rounded to zero: a 1-cent category among
 * millions keeps a tiny but real share. Each bigint converts with ~16
 * significant digits, plenty for geometry.
 */
function fractionOf(part: bigint, whole: bigint): number {
  if (whole === 0n) return 0
  return Number(part) / Number(whole)
}

/**
 * Spending per category, largest first (ties by name, so the order is
 * deterministic). Past `limit` categories the tail folds into one "Other"
 * slice; a single extra category is shown rather than folded alone.
 */
export function categoryBreakdown(
  expenses: readonly ChartExpense[],
  limit = CATEGORY_LIMIT,
): CategoryBreakdown {
  const byName = new Map<string, CategorySlice>()
  let total = 0n
  for (const { category, groupAmount } of expenses) {
    total += groupAmount
    const slice = byName.get(category.name) ?? {
      key: `category:${category.name}`,
      name: category.name,
      icon: category.icon,
      total: 0n,
      count: 0,
      fraction: 0,
      isOther: false,
    }
    slice.total += groupAmount
    slice.count += 1
    byName.set(category.name, slice)
  }

  const sorted = [...byName.values()].sort((a, b) =>
    a.total === b.total
      ? a.name.localeCompare(b.name)
      : a.total > b.total
        ? -1
        : 1,
  )
  let slices = sorted
  if (sorted.length > limit + 1) {
    const tail = sorted.slice(limit)
    slices = [
      ...sorted.slice(0, limit),
      {
        key: OTHER_KEY,
        name: `Other (${tail.length} categories)`,
        icon: 'ellipsis',
        total: tail.reduce((sum, s) => sum + s.total, 0n),
        count: tail.reduce((sum, s) => sum + s.count, 0),
        fraction: 0,
        isOther: true,
      },
    ]
  }
  for (const slice of slices) slice.fraction = fractionOf(slice.total, total)
  return { total, categories: sorted.length, slices }
}

// ------------------------------------------------------------ by member

export interface MemberContribution {
  memberId: string
  name: string
  removed: boolean
  /** Their account was deleted (#28): named with the mark. */
  accountDeleted: boolean
  /** What this member paid out. */
  paid: bigint
  /** What this member's shares of those expenses add up to. */
  share: bigint
}

/**
 * Paid vs share per member, in the members' own order. A removed member
 * appears only while the shown expenses involve them.
 */
export function memberContributions(
  expenses: readonly ChartExpense[],
  members: readonly ChartMember[],
): MemberContribution[] {
  const rows = new Map<string, MemberContribution>(
    members.map((m) => [
      m.id,
      {
        memberId: m.id,
        name: m.name,
        removed: m.removed,
        accountDeleted: m.accountDeleted ?? false,
        paid: 0n,
        share: 0n,
      },
    ]),
  )
  for (const expense of expenses) {
    const payer = rows.get(expense.payerId)
    if (payer) payer.paid += expense.groupAmount
    for (const split of expense.splits) {
      const row = rows.get(split.memberId)
      if (row) row.share += split.owed
    }
  }
  return [...rows.values()].filter(
    (row) => !row.removed || row.paid !== 0n || row.share !== 0n,
  )
}
