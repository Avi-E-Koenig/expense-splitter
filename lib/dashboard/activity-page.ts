/**
 * The activity list in pages (#166, story 92): the page ships the first
 * ACTIVITY_PAGE_SIZE rows of the (filtered) list and "Load more" asks for
 * the next ones. Balances, settle-up and the summaries never come from a
 * page: the server computes them over the whole ledger (ledgerSummary).
 *
 * Pages are keyset, not offset: a cursor is the last row's sort key
 * (occurred_on, created_at, id), the same order the list shows
 * (rows.ts newestFirst). A write elsewhere between two loads then moves
 * the rows around the cursor without repeating or skipping one that was
 * already on either side of it.
 *
 * No Next or React here: the server action, the page and the tests share
 * this code.
 */
import { isDay } from './filters'
import {
  compare,
  newestFirst,
  timestampMicros,
  type ActivityItem,
} from './rows'
import type { Debt } from '@/lib/money/settle-types'
import { isUuid } from '@/lib/uuid'

/** Rows on the first page, and per "Load more". */
export const ACTIVITY_PAGE_SIZE = 25

/**
 * The most rows one reload of a loaded list returns (a refresh after a
 * write keeps what the user had loaded). Past this, the list is cut and
 * "Load more" carries on from there.
 */
export const ACTIVITY_RELOAD_LIMIT = 1000

/** A row's place in the list: its sort key. */
export interface ActivityCursor {
  occurredOn: string
  createdAt: string
  id: string
}

export function cursorOf(item: ActivityItem): ActivityCursor {
  return { occurredOn: item.occurredOn, createdAt: item.createdAt, id: item.id }
}

/** A cursor from the client, checked; null if it isn't one. */
export function parseCursor(value: unknown): ActivityCursor | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  const { occurredOn, createdAt, id } = v
  if (
    typeof occurredOn !== 'string' ||
    typeof createdAt !== 'string' ||
    typeof id !== 'string' ||
    Object.keys(v).length !== 3
  ) {
    return null
  }
  if (!isDay(occurredOn) || !isUuid(id) || createdAt.length > 40) return null
  try {
    timestampMicros(createdAt)
  } catch {
    return null
  }
  return { occurredOn, createdAt, id }
}

export interface ActivityPage {
  items: ActivityItem[]
  /** Rows remain after the last one returned. */
  hasMore: boolean
}

/**
 * One page of `sorted` (newest first, as the list shows it):
 *
 * - `after`: only rows that sort after this cursor (null: from the top);
 * - `through`: every row up to and including this cursor's place (a
 *   reload of what the user had loaded), at most ACTIVITY_RELOAD_LIMIT;
 * - otherwise ACTIVITY_PAGE_SIZE rows.
 */
export function activityPage(
  sorted: readonly ActivityItem[],
  {
    after = null,
    through = null,
  }: { after?: ActivityCursor | null; through?: ActivityCursor | null },
): ActivityPage {
  // Binary search would do; the list is already in memory and sorted, and
  // a linear scan keeps the comparison in one place.
  const start =
    after === null
      ? 0
      : firstIndex(sorted, (item) => newestFirst(item, after) > 0)
  let end: number
  if (through === null) {
    end = Math.min(sorted.length, start + ACTIVITY_PAGE_SIZE)
  } else {
    const past = firstIndex(sorted, (item) => newestFirst(item, through) > 0)
    end = Math.min(Math.max(past, start), start + ACTIVITY_RELOAD_LIMIT)
  }
  return { items: sorted.slice(start, end), hasMore: end < sorted.length }
}

function firstIndex(
  items: readonly ActivityItem[],
  test: (item: ActivityItem) => boolean,
): number {
  const i = items.findIndex(test)
  return i === -1 ? items.length : i
}

/** Expenses and settlements in a list, counted apart. */
export interface ActivityTotals {
  expenses: number
  settlements: number
}

export function activityTotals(items: readonly ActivityItem[]): ActivityTotals {
  let expenses = 0
  for (const item of items) if (item.kind === 'expense') expenses++
  return { expenses, settlements: items.length - expenses }
}

/**
 * What the client needs from the WHOLE ledger, without its rows: the
 * debts settle-up's "who owes whom" view starts from (one per ordered
 * pair: directDebts nets pairs anyway, so the sums give the same
 * answer), how many rows there are, and when each settlement was
 * recorded (the edit form's "settled since" warning).
 */
export interface LedgerSummary {
  debts: Debt[]
  /** Expenses plus settlements. */
  count: number
  /** Each settlement's created_at, oldest first. */
  settlementTimes: string[]
}

/** The ledger as debts: a split owes its payer; a payment is owed back. */
export function debtsOf(item: ActivityItem): Debt[] {
  if (item.kind === 'expense') {
    return item.splits.map((s) => ({
      from: s.memberId,
      to: item.payerId,
      amount: s.owed,
    }))
  }
  // A paid B: B now owes A that back.
  return [{ from: item.to, to: item.from, amount: item.groupAmount }]
}

/** Debts summed per ordered pair (from → to), in a stable order. */
export function sumDebts(debts: Iterable<Debt>): Debt[] {
  const sums = new Map<string, Debt>()
  for (const d of debts) {
    const key = `${d.from}|${d.to}`
    const prev = sums.get(key)
    sums.set(key, { ...d, amount: (prev?.amount ?? 0n) + d.amount })
  }
  return [...sums.values()].sort(
    (a, b) => compare(a.from, b.from) || compare(a.to, b.to),
  )
}

export function ledgerSummary(
  activity: readonly ActivityItem[],
): LedgerSummary {
  return {
    debts: sumDebts(activity.flatMap(debtsOf)),
    count: activity.length,
    settlementTimes: activity
      .filter((item) => item.kind === 'settlement')
      .map((item) => item.createdAt)
      .sort(),
  }
}
