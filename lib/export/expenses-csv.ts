/**
 * A group's expenses as CSV (issue #23). Pure: the caller loads the rows.
 *
 * The caller applies the active date filter and the sort order: this takes
 * the expenses already filtered and writes them in the order given. It also
 * passes every member that can appear (payer or share), removed members
 * included, in the group's member order; that order sets the share columns.
 *
 * Columns, in this order: Date, Description, Amount, Currency,
 * Amount (<group currency>), Category, Paid by, Split type, then one column
 * per member with that member's share. A share is in the expense's original
 * currency, so a row's shares sum to its Amount and the Currency column
 * labels both. An empty share cell means the member wasn't in the split;
 * "0.00" means a zero share.
 *
 * Amount (<group currency>) is the expense in the group's currency (#12,
 * docs/fx.md §7), the figure balances use. The caller decides what that
 * figure is (group-export.ts `expenseGroupAmount`); this only writes it.
 *
 * Amounts are minor-unit bigints written as exact decimals via lib/money
 * (never through a JS number). Every cell is guarded against formula
 * injection by toCsv.
 */
import { amountToString } from '@/lib/money/decimal'
import type { CurrencyCode } from '@/lib/money/currencies'
import type { MinorUnits } from '@/lib/money/types'
import { guardFormula, toCsv, type CsvOptions } from './csv'

export type CsvSplitType = 'equal' | 'exact' | 'percentage' | 'shares'

export interface CsvMember {
  readonly id: string
  /** Display name, as shown in the app. */
  readonly name: string
}

export interface CsvExpense {
  /** The expense date, `YYYY-MM-DD` (Postgres `date` text). */
  readonly occurredOn: string
  readonly description: string
  /** Original amount in `currency`'s minor units. */
  readonly amountMinor: MinorUnits
  readonly currency: CurrencyCode
  /** The expense in the group currency's minor units. */
  readonly groupAmountMinor: MinorUnits
  /** Category display name; null writes an empty cell. */
  readonly category: string | null
  readonly payerId: string
  readonly splitType: CsvSplitType
  /** Member id → original-currency share in minor units. */
  readonly shares: ReadonlyMap<string, MinorUnits>
}

export interface ExpensesCsvInput {
  /** Names the group-amount column and sets its minor units. */
  readonly groupCurrency: CurrencyCode
  readonly members: readonly CsvMember[]
  readonly expenses: readonly CsvExpense[]
}

/** The fixed columns, before the member share columns. */
export function expenseCsvColumns(groupCurrency: CurrencyCode): string[] {
  return [
    'Date',
    'Description',
    'Amount',
    'Currency',
    `Amount (${groupCurrency})`,
    'Category',
    'Paid by',
    'Split type',
  ]
}

const SPLIT_TYPE_LABELS: Record<CsvSplitType, string> = {
  equal: 'Equal',
  exact: 'Exact',
  percentage: 'Percentage',
  shares: 'Shares',
}

/**
 * Member display names → unique labels, in member order: the share column
 * headers and the "Paid by" values. Uniqueness is judged on the text as it
 * is written to the file, after the formula guard, so "=Alex" (written
 * "'=Alex") and a member named "'=Alex" don't share a header. A label
 * already taken (by an earlier member, one of `fixedColumns`, or a later member's
 * own name for a suffix) gets the lowest free " (n)" suffix, n >= 2.
 * Exact, case-sensitive comparison; names are not trimmed.
 */
export function memberColumnHeaders(
  names: readonly string[],
  fixedColumns: readonly string[],
): string[] {
  const used = new Set<string>(fixedColumns.map(guardFormula))
  const taken = new Set(names.map(guardFormula))
  return names.map((name) => {
    let label = name
    if (used.has(guardFormula(label))) {
      let n = 2
      const candidate = () => `${name} (${n})`
      while (
        used.has(guardFormula(candidate())) ||
        taken.has(guardFormula(candidate()))
      ) {
        n++
      }
      label = candidate()
    }
    used.add(guardFormula(label))
    return label
  })
}

export function expensesToCsv(
  input: ExpensesCsvInput,
  options: CsvOptions = {},
): string {
  // One label per member, used for both the share column header and
  // "Paid by", so a duplicate name reads the same in both places.
  const columns = expenseCsvColumns(input.groupCurrency)
  const headers = memberColumnHeaders(
    input.members.map((m) => m.name),
    columns,
  )
  const labels = new Map<string, string>()
  input.members.forEach((member, i) => {
    if (labels.has(member.id)) {
      throw new Error(`duplicate member id: ${member.id}`)
    }
    labels.set(member.id, headers[i])
  })
  const labelOf = (id: string): string => {
    const label = labels.get(id)
    if (label === undefined) throw new Error(`unknown member id: ${id}`)
    return label
  }

  const header = [...columns, ...headers]

  const rows = input.expenses.map((expense) => {
    for (const id of expense.shares.keys()) labelOf(id)
    return [
      expense.occurredOn,
      expense.description,
      amountToString(expense.amountMinor, expense.currency),
      expense.currency,
      amountToString(expense.groupAmountMinor, input.groupCurrency),
      expense.category ?? '',
      labelOf(expense.payerId),
      SPLIT_TYPE_LABELS[expense.splitType],
      ...input.members.map((member) => {
        const share = expense.shares.get(member.id)
        return share === undefined
          ? ''
          : amountToString(share, expense.currency)
      }),
    ]
  })

  return toCsv([header, ...rows], options)
}
