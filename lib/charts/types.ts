/**
 * What the charts read from the ledger. These are the subsets of the
 * dashboard's ActivityItem / Member types (lib/dashboard/rows.ts, #54) that
 * the charts use, so the dashboard's own rows pass in unchanged. Once #54 is
 * on main they can become Pick<>s of those types.
 *
 * Amounts are group-currency minor units, as bigint.
 */

export interface ChartSplit {
  memberId: string
  /** This member's share, in the group currency. */
  owed: bigint
}

export interface ChartExpense {
  kind: 'expense'
  id: string
  payerId: string
  /** A `date` column: "2024-03-27". */
  occurredOn: string
  groupAmount: bigint
  category: { name: string; icon: string }
  splits: readonly ChartSplit[]
}

/** Settlements move money between members; they are never spending. */
export interface ChartSettlement {
  kind: 'settlement'
  id: string
  occurredOn: string
  groupAmount: bigint
}

export type ChartActivity = ChartExpense | ChartSettlement

export interface ChartMember {
  id: string
  name: string
  removed: boolean
}

/**
 * The dashboard's active filters (#14), all combinable. Dates are inclusive
 * "YYYY-MM-DD". A member matches as payer or participant.
 */
export interface ChartFilters {
  from?: string
  to?: string
  categories?: readonly string[]
  memberIds?: readonly string[]
}
