/**
 * A group's expenses as CSV (issue #23). Pure: the caller loads the rows.
 *
 * The caller applies the active date filter and the sort order: this takes
 * the expenses already filtered and writes them in the order given. It also
 * passes every member that can appear (payer or share), removed members
 * included, in the group's member order; that order sets the share columns.
 *
 * Columns, in this order: Date, Description, Amount, Currency, Category,
 * Paid by, Split type, then one column per member with that member's share.
 * A share is in the expense's original currency, so a row's shares sum to
 * its Amount and the Currency column labels both. An empty share cell means
 * the member wasn't in the split; "0.00" means a zero share.
 *
 * Amounts are minor-unit bigints written as exact decimals via lib/money
 * (never through a JS number). Every cell is guarded against formula
 * injection by toCsv.
 */
import { amountToString } from '@/lib/money/decimal'
import type { CurrencyCode } from '@/lib/money/currencies'
import type { MinorUnits } from '@/lib/money/types'
import { toCsv, type CsvOptions } from './csv'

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
  /** Category display name; null writes an empty cell. */
  readonly category: string | null
  readonly payerId: string
  readonly splitType: CsvSplitType
  /** Member id → original-currency share in minor units. */
  readonly shares: ReadonlyMap<string, MinorUnits>
}

export interface ExpensesCsvInput {
  readonly members: readonly CsvMember[]
  readonly expenses: readonly CsvExpense[]
}

export const EXPENSE_CSV_COLUMNS = [
  'Date',
  'Description',
  'Amount',
  'Currency',
  'Category',
  'Paid by',
  'Split type',
] as const

const SPLIT_TYPE_LABELS: Record<CsvSplitType, string> = {
  equal: 'Equal',
  exact: 'Exact',
  percentage: 'Percentage',
  shares: 'Shares',
}

/**
 * Member display names → unique column headers, in member order. A name
 * already taken (by an earlier member or a fixed column) gets the lowest
 * free " (n)" suffix, n >= 2. Exact, case-sensitive comparison.
 */
export function memberColumnHeaders(names: readonly string[]): string[] {
  const used = new Set<string>(EXPENSE_CSV_COLUMNS)
  const taken = new Set(names)
  return names.map((name) => {
    let header = name
    if (used.has(header)) {
      let n = 2
      // Skip suffixes in use, or a later member's own name.
      while (used.has(`${name} (${n})`) || taken.has(`${name} (${n})`)) n++
      header = `${name} (${n})`
    }
    used.add(header)
    return header
  })
}

export function expensesToCsv(
  input: ExpensesCsvInput,
  options: CsvOptions = {},
): string {
  const names = new Map<string, string>()
  for (const member of input.members) {
    if (names.has(member.id)) {
      throw new Error(`duplicate member id: ${member.id}`)
    }
    names.set(member.id, member.name)
  }
  const nameOf = (id: string): string => {
    const name = names.get(id)
    if (name === undefined) throw new Error(`unknown member id: ${id}`)
    return name
  }

  const header = [
    ...EXPENSE_CSV_COLUMNS,
    ...memberColumnHeaders(input.members.map((m) => m.name)),
  ]

  const rows = input.expenses.map((expense) => {
    for (const id of expense.shares.keys()) nameOf(id)
    return [
      expense.occurredOn,
      expense.description,
      amountToString(expense.amountMinor, expense.currency),
      expense.currency,
      expense.category ?? '',
      nameOf(expense.payerId),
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
