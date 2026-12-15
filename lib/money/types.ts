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
  /**
   * Member id: a canonical lowercase UUID (8-4-4-4-12 hex, as Postgres prints
   * a `uuid`). Unique within one call. With only 0-9, a-f and dashes at fixed
   * positions, JS code-unit order (`a < b`) equals Postgres `uuid` order
   * (byte order). SQL port: compare the `uuid` values, or their text with
   * COLLATE "C", never a locale collation.
   */
  readonly id: string
  /** Relative weight, >= 0n. 0n means the part takes no share (gets 0n). */
  readonly weight: bigint
  /**
   * The member's sort order in the group (lower first): a tie-breaker.
   * A non-negative safe integer (`Number.isSafeInteger(order) && order >= 0`);
   * NaN, ±Infinity, fractions and negatives are INVALID_ORDER. Need not be
   * unique (the id breaks the last tie).
   */
  readonly order: number
}

/**
 * Split `totalMinor` across `parts` in proportion to their weights so the
 * results sum exactly to `totalMinor` (largest remainder method).
 *
 * Valid input (allocate checks all of this itself; see "Validation
 * ownership" below):
 * - `totalMinor >= 0n`. A zero total is allowed and gives every part 0n
 *   (e.g. an amount that converts to 0 in a rebase).
 * - `parts` is non-empty; ids are canonical lowercase UUIDs and unique;
 *   every `order` is a non-negative safe integer; every weight >= 0n; the
 *   weights sum to more than 0n.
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
 * - Deterministic: the same input gives the same amount per id whatever the
 *   order of `parts`. The Map's iteration order is NOT part of the contract;
 *   callers look amounts up by id. Inputs are not mutated.
 * - Exact for any size: amounts above Number.MAX_SAFE_INTEGER stay exact
 *   (bigint all the way; no Number conversion).
 *
 * Invalid input throws an `AllocationError` (see below).
 *
 * Validation ownership (the same split in TS and in the SQL port):
 * - allocate checks the structure: EMPTY_PARTS, DUPLICATE_ID, INVALID_ID,
 *   INVALID_ORDER, NEGATIVE_TOTAL, NEGATIVE_WEIGHT, ZERO_TOTAL_WEIGHT.
 * - The split-type reductions (weights.ts) check only their own inputs:
 *   INVALID_SHARES, INVALID_PERCENT, PERCENT_NOT_100, NEGATIVE_EXACT_AMOUNT,
 *   NON_POSITIVE_EXPENSE_TOTAL, EXACT_SUM_MISMATCH. They do not repeat
 *   allocate's checks: their output always goes through allocate, which
 *   rejects e.g. an empty or duplicated member list.
 */
export type Allocate = (
  totalMinor: MinorUnits,
  parts: readonly AllocationPart[],
  payerId: string | null,
) => Map<string, MinorUnits>

/** Why an allocation or split-type reduction was rejected. */
export type AllocationErrorCode =
  // Checked by allocate:
  | 'EMPTY_PARTS'
  | 'DUPLICATE_ID'
  | 'INVALID_ID' // not a canonical lowercase UUID
  | 'INVALID_ORDER' // not a non-negative safe integer
  | 'NEGATIVE_TOTAL'
  | 'NEGATIVE_WEIGHT'
  | 'ZERO_TOTAL_WEIGHT'
  // Checked by the split-type reductions (weights.ts):
  | 'INVALID_SHARES' // negative share count
  | 'INVALID_PERCENT' // doesn't match the percent grammar
  | 'PERCENT_NOT_100' // basis points don't total 10000n
  | 'NEGATIVE_EXACT_AMOUNT'
  | 'NON_POSITIVE_EXPENSE_TOTAL' // an exact split's original amount is <= 0
  | 'EXACT_SUM_MISMATCH' // exact amounts don't sum to the original amount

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
