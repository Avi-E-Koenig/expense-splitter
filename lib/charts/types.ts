/**
 * What the charts read from the ledger: the subsets of the dashboard's rows
 * (lib/dashboard/rows.ts) they use, so the dashboard's own ActivityItem and
 * Member values pass in unchanged, and fixtures and tests need only these
 * fields.
 *
 * Amounts are group-currency minor units, as bigint.
 */
import type {
  ExpenseItem,
  Member,
  SettlementItem,
  Split,
} from '@/lib/dashboard/rows'

/** A member's share of an expense; `owed` is in the group currency. */
export type ChartSplit = Pick<Split, 'memberId' | 'owed'>

export type ChartExpense = Pick<
  ExpenseItem,
  'kind' | 'id' | 'payerId' | 'occurredOn' | 'groupAmount' | 'category'
> & { splits: readonly ChartSplit[] }

/** Settlements move money between members; they are never spending. */
export type ChartSettlement = Pick<
  SettlementItem,
  'kind' | 'id' | 'occurredOn' | 'groupAmount'
>

export type ChartActivity = ChartExpense | ChartSettlement

export type ChartMember = Pick<Member, 'id' | 'name' | 'removed'> &
  Partial<Pick<Member, 'accountDeleted'>>

/**
 * The dashboard's active filters (#14), all combinable. Dates are inclusive
 * "YYYY-MM-DD". A member matches as payer or participant (memberRole).
 */
export interface ChartFilters {
  from?: string
  to?: string
  categories?: readonly string[]
  memberIds?: readonly string[]
  /** How a member in memberIds matches; "any" (the default) is either. */
  memberRole?: 'any' | 'payer' | 'participant'
}
