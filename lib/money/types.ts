/**
 * The money-domain contract (issue #5). Types and rules only; no logic.
 *
 * Avi implements `allocate` (allocate.ts) and the split-type reductions
 * (weights.ts) against this file. Change it only by agreement: the PL/pgSQL
 * port and the TS-vs-SQL differential tests mirror it.
 *
 * Units: every amount is an integer count of the currency's minor unit
 * (cents for USD, yen for JPY, fils for KWD) held as a `bigint`. Never a
 * float, never a `number`.
 */

/** Integer amount in a currency's minor unit, e.g. $24.50 → 2450n. */
export type MinorUnits = bigint

/** One participant in a split, already reduced to an integer weight. */
export interface AllocationPart {
  /** Member id. Unique within one call. */
  readonly id: string
  /** Relative weight, >= 0n. 0n means the part takes no share (gets 0n). */
  readonly weight: bigint
  /** The member's sort order in the group (lower first): a tie-breaker. */
  readonly order: number
}

/**
 * Split `totalMinor` across `parts` in proportion to their weights so the
 * results sum exactly to `totalMinor` (largest remainder method).
 *
 * Valid input:
 * - `totalMinor >= 0n`. A zero total is allowed and gives every part 0n.
 * - `parts` is non-empty, ids are unique, every weight >= 0n, and the weights
 *   sum to more than 0n.
 * - `payerId` may be null, or an id that is not in `parts`.
 *
 * Result:
 * - A Map with one entry for every supplied part (zero-weight parts too),
 *   values >= 0n, summing to `totalMinor`.
 * - Each part first gets floor(totalMinor * weight / totalWeight). The
 *   leftover minor units then go one each, in this order:
 *   1. larger fractional remainder first;
 *   2. among equal remainders: the payer first, only if the payer is in
 *      `parts` with weight > 0n;
 *   3. then lower `order`;
 *   4. then id, by plain code-unit comparison (`a < b`), not locale.
 * - Deterministic: the same input gives the same output whatever the order of
 *   `parts`. Inputs are not mutated.
 *
 * Invalid input throws an `AllocationError` (see below).
 */
export type Allocate = (
  totalMinor: MinorUnits,
  parts: readonly AllocationPart[],
  payerId: string | null,
) => Map<string, MinorUnits>

/** Why an allocation or split-type reduction was rejected. */
export type AllocationErrorCode =
  | 'EMPTY_PARTS'
  | 'DUPLICATE_ID'
  | 'NEGATIVE_TOTAL'
  | 'NEGATIVE_WEIGHT'
  | 'ZERO_TOTAL_WEIGHT'
  | 'INVALID_SHARES' // not a non-negative integer
  | 'INVALID_PERCENT' // not a decimal string with at most 2 decimals
  | 'PERCENT_NOT_100' // basis points don't total 10000n
  | 'EXACT_SUM_MISMATCH' // exact amounts don't sum to the total

/** Thrown for invalid money input. Tests assert on `code`, not on message. */
export class AllocationError extends Error {
  readonly code: AllocationErrorCode

  constructor(code: AllocationErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'AllocationError'
    this.code = code
  }
}

/**
 * A split participant before reduction to weights: who, and their sort order.
 * The split-type input (shares, percent, exact amount) is added per type in
 * weights.ts.
 */
export interface SplitMember {
  readonly id: string
  readonly order: number
}
