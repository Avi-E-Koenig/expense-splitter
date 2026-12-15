/**
 * The settle-up contract (issue #13): `simplify` and `directDebts`. Types
 * and rules only; the logic is in simplify.ts. Additive: the allocate
 * contract in types.ts is unchanged.
 *
 * Units as in types.ts: bigint minor units of the group currency.
 */
import type { MinorUnits } from './types'

/** A group member as both functions see them: who, and their sort order. */
export interface SettleMember {
  /** Canonical lowercase UUID, unique within one call (see types.ts). */
  readonly id: string
  /** Non-negative safe integer; lower first. Need not be unique. */
  readonly order: number
}

/**
 * One member's net position in the group currency.
 * `net > 0n`: the group owes them (creditor). `net < 0n`: they owe (debtor).
 */
export interface NetBalance extends SettleMember {
  readonly net: MinorUnits
}

/**
 * "`from` owes `to` `amount`". The input edges of `directDebts` and the
 * output payments of both functions use this shape. In the output,
 * `from !== to` and `amount > 0n` always.
 */
export interface Debt {
  readonly from: string
  readonly to: string
  readonly amount: MinorUnits
}

/**
 * Suggested payments that settle every net, by greedy matching: pay the
 * largest creditor from the largest debtor, the smaller of the two amounts,
 * and repeat until every net is zero.
 *
 * Valid input:
 * - ids are canonical lowercase UUIDs and unique; every `order` is a
 *   non-negative safe integer; every |net| is within the aggregate range
 *   (checkRange(net, 'aggregate')); the nets sum to exactly 0n.
 * - An empty list is valid (no payments).
 *
 * Result:
 * - Applying the payments brings every member's net to 0n.
 * - Each step settles at least one member in full, so there are at most
 *   (members with a non-zero net) − 1 payments, never more than n − 1.
 * - NOT guaranteed minimal. The minimum is NP-hard (it needs the largest
 *   number of disjoint zero-sum subsets of the nets); greedy is a fast,
 *   deterministic approximation. The UI shows the actual counts and claims
 *   a reduction only when there is one.
 * - Each payment is at most the largest |net|, so within the aggregate
 *   range, but it may exceed one transaction's limit
 *   (MAX_ABS_AMOUNT_MINOR); recording it is the settle UX's job (#26).
 * - Tie-break when two creditors (or two debtors) have the same |net|:
 *   lower `order`, then id by code units (`a < b`), as in allocate.
 * - The array order is the step order and IS part of the contract (it is
 *   shown to the user). The result does not depend on the input order.
 *   Inputs are not mutated.
 * - O(n²): at most n − 1 steps, each a linear scan (n ≤ 20 per group).
 *
 * Invalid input throws a SimplifyError (a net that is not a bigint is
 * INVALID_AMOUNT), or a MoneyInputError AMOUNT_OUT_OF_RANGE from
 * checkRange. A plain Error means a broken internal invariant (a bug),
 * never bad input: e.g. balances left after n − 1 steps.
 */
export type Simplify = (nets: readonly NetBalance[]) => Debt[]

/**
 * The read-only "direct debts" view: who owes whom from the ledger itself,
 * after pairwise netting and cycle cancellation.
 *
 * Input edges (the caller maps the ledger):
 * - expense: each split member m owes the payer m's owed amount
 *   ({ from: m, to: payer, amount: owed });
 * - settlement: A paid B x, so B now "owes" A x back
 *   ({ from: B, to: A, amount: x }).
 * A self-edge (the payer's own share) or a 0n edge changes nothing, so it
 * is accepted and ignored. Every input amount is a bigint within the
 * aggregate range.
 *
 * Steps:
 * 1. Pairwise netting: per unordered pair, sum both directions and keep
 *    one edge for the difference (none if it is 0n).
 * 2. Cycle cancellation: while the graph has a directed cycle, subtract
 *    the cycle's smallest amount from each of its edges and drop the edges
 *    that reach 0n. Every member on a cycle loses the same in and out, so
 *    nets are unchanged; each pass removes at least one edge, so it ends.
 *    The cycle found is fixed: depth-first search from members in
 *    (order, id) order, neighbours in (order, id) order, first cycle seen.
 *
 * Result:
 * - Every member's net equals the input edges' net; no directed cycles;
 *   every output pair was a pair in the netted ledger, with an amount no
 *   larger than its netted amount.
 * - Sorted by (from order, from id, to order, to id); independent of the
 *   input order of `members` and `edges`. Inputs are not mutated.
 * - Output amounts are exact and NOT range-bounded: netting sums every
 *   edge of a pair, so two maximal edges give 2 × MAX_ABS_AGGREGATE_MINOR.
 *   The view is read-only; bounds apply where amounts are persisted.
 * - Cost, with L input edges, V members and E netted edges (E ≤ V²/2):
 *   netting O(L); each cancellation pass is a DFS that scans the sorted
 *   members per vertex, O(V²); at most E + 1 passes. Total
 *   O(L + (E + 1)·V²), worst case O(L + V⁴): trivial at 20 members.
 *
 * Invalid input: `members` as for simplify (without nets); an edge naming
 * an id not in `members` is UNKNOWN_MEMBER; an amount that is not a
 * bigint is INVALID_AMOUNT; a negative one is NEGATIVE_AMOUNT. A plain
 * Error means a broken internal invariant (a bug), never bad input.
 */
export type DirectDebts = (
  members: readonly SettleMember[],
  edges: readonly Debt[],
) => Debt[]

/** Why simplify or directDebts rejected their input. */
export type SimplifyErrorCode =
  | 'INVALID_ID' // not a string holding a canonical lowercase UUID
  | 'DUPLICATE_ID'
  | 'INVALID_ORDER' // not a non-negative safe integer
  | 'NETS_NOT_ZERO_SUM' // simplify: the nets don't add up to 0n
  | 'UNKNOWN_MEMBER' // directDebts: an edge names an id not in members
  | 'NEGATIVE_AMOUNT' // directDebts: an edge amount below 0n
  | 'INVALID_AMOUNT' // a net or edge amount that is not a bigint

/** Thrown for invalid settle-up input. Tests assert on `code`. */
export class SimplifyError extends Error {
  readonly code: SimplifyErrorCode

  constructor(code: SimplifyErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'SimplifyError'
    this.code = code
  }
}
