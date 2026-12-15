/**
 * Spending by category (#14): expenses only, in the group currency, every
 * category the filtered expenses use (custom ones included, no "top N"
 * cut: the donut groups its tail, this table doesn't).
 *
 * Percentages are whole tenths of a percent, apportioned by largest
 * remainder over exact bigint shares, so they always add up to 100.0%.
 */
import type { ExpenseItem } from './rows'

export interface BreakdownRow {
  name: string
  icon: string
  count: number
  total: bigint
  /** Tenths of a percent: 333 is 33.3%. */
  tenths: number
}

export interface SpendingBreakdown {
  total: bigint
  rows: BreakdownRow[]
}

type Input = Pick<ExpenseItem, 'category' | 'groupAmount'>

export function spendingBreakdown(
  expenses: readonly Input[],
): SpendingBreakdown {
  const byName = new Map<string, BreakdownRow>()
  let total = 0n
  for (const { category, groupAmount } of expenses) {
    total += groupAmount
    const row = byName.get(category.name) ?? {
      name: category.name,
      icon: category.icon,
      count: 0,
      total: 0n,
      tenths: 0,
    }
    row.count += 1
    row.total += groupAmount
    byName.set(category.name, row)
  }
  const rows = [...byName.values()].sort((a, b) =>
    a.total === b.total
      ? a.name.localeCompare(b.name)
      : a.total > b.total
        ? -1
        : 1,
  )
  if (total > 0n) apportion(rows, total)
  return { total, rows }
}

/** Largest remainder: floor every share, then hand out the leftovers. */
function apportion(rows: BreakdownRow[], total: bigint) {
  const remainders = rows.map((row, index) => {
    const scaled = row.total * 1000n
    row.tenths = Number(scaled / total)
    return { index, remainder: scaled % total }
  })
  let left = 1000 - rows.reduce((sum, r) => sum + r.tenths, 0)
  // Biggest remainder first; ties keep the rows' own order.
  remainders.sort((a, b) =>
    a.remainder === b.remainder
      ? a.index - b.index
      : a.remainder > b.remainder
        ? -1
        : 1,
  )
  for (const { index } of remainders) {
    if (left === 0) break
    rows[index].tenths += 1
    left -= 1
  }
}

export function percentLabel(tenths: number): string {
  const whole = Math.trunc(tenths / 10)
  const tenth = tenths % 10
  return tenth === 0 ? `${whole}%` : `${whole}.${tenth}%`
}
