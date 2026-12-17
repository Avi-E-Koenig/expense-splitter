/**
 * A group page's CSV export (#23): which members get a column, and the
 * file's name. The writing itself is expenses-csv.ts (#60).
 */
import type { DashboardFilters } from '@/lib/dashboard/filters'
import { memberName } from '@/lib/dashboard/present'
import type { ExpenseItem, Member } from '@/lib/dashboard/rows'
import type { CurrencyCode } from '@/lib/money/currencies'
import type { MinorUnits } from '@/lib/money/types'
import { expensesToCsv } from './expenses-csv'

/**
 * The expense in the group currency, as the CSV's "Amount (<group
 * currency>)" column writes it (docs/fx.md §7). The one place that decides
 * this figure for the export.
 *
 * It is the snapshot's group_amount_minor, which get_group_snapshot
 * composes at read time (#20, docs/fx.md §9): for a row saved before a
 * currency rebase, its stored amount carried through each later rebase's
 * rate into today's currency, the same figure the balances use. Never the
 * stored column (stored_group_amount_minor), which stays in the currency
 * of its save.
 */
export function expenseGroupAmount(expense: ExpenseItem): MinorUnits {
  return expense.groupAmount
}

/**
 * The expenses as CSV, in the order given (the page's: newest first, after
 * the active filters). A share column for every active member, and for a
 * removed member only when they pay or share in an exported expense.
 *
 * A deleted account (#28) keeps its stored name with " (deleted account)"
 * appended, in its column header and in Paid by, as the app shows it: a
 * spreadsheet has no other way to tell that member apart.
 */
export function groupExpensesCsv(
  groupCurrency: CurrencyCode,
  members: readonly Member[],
  expenses: readonly ExpenseItem[],
): string {
  const appear = new Set<string>()
  for (const e of expenses) {
    appear.add(e.payerId)
    for (const s of e.splits) appear.add(s.memberId)
  }
  return expensesToCsv({
    groupCurrency,
    members: members
      .filter((m) => !m.removed || appear.has(m.id))
      .map((m) => ({ id: m.id, name: memberName(m) })),
    expenses: expenses.map((e) => ({
      occurredOn: e.occurredOn,
      description: e.description,
      amountMinor: e.amount,
      currency: e.currency,
      groupAmountMinor: expenseGroupAmount(e),
      category: e.category.name,
      payerId: e.payerId,
      splitType: e.splitType,
      shares: new Map(e.splits.map((s) => [s.memberId, s.share])),
    })),
  })
}

const SLUG_MAX = 60

/**
 * "trip-to-japan_2024-03-01_2024-03-31.csv": the group, then the dates
 * applied, then "_filtered" when a category or member filter narrows it
 * too. ASCII only (a header-safe name); a name with no Latin letters or
 * digits falls back to "group".
 */
export function exportFilename(
  groupName: string,
  filters: DashboardFilters,
): string {
  const slug =
    groupName
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, SLUG_MAX)
      .replace(/-+$/, '') || 'group'
  const parts = [slug]
  if (filters.from && filters.to) parts.push(filters.from, filters.to)
  else if (filters.from) parts.push(`from-${filters.from}`)
  else if (filters.to) parts.push(`to-${filters.to}`)
  if (filters.category || filters.member) parts.push('filtered')
  return `${parts.join('_')}.csv`
}
