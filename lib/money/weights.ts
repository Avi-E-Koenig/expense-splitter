/**
 * Split types reduced to integer weights for `allocate` (Avi implements these).
 *
 * Every split type becomes `AllocationPart[]`, so one algorithm (allocate)
 * does all rounding:
 * - equal:   weight 1n for each included member.
 * - shares:  weight = the member's share count. Whole shares only: the spec
 *            ("Alice: 2 shares, Bob: 1 share") and the FM data use integers.
 * - percent: weight = basis points, parsed from a decimal string
 *            ("33.33" → 3333n, "30" → 3000n). At most 2 decimals; the total
 *            must be exactly 10000n (100.00%).
 * - exact:   weight = the member's amount in minor units; the amounts must
 *            sum to the total, so allocate returns them unchanged.
 *
 * Invalid input throws `AllocationError` with the matching code.
 */
import type { AllocationPart, MinorUnits, SplitMember } from './types'

/** Equal split among the included members: weight 1n each. */
export function equalWeights(
  members: readonly SplitMember[],
): AllocationPart[] {
  void members
  throw new Error('not implemented')
}

/** Shares split. `shares` is a whole number >= 0n (INVALID_SHARES otherwise). */
export function sharesWeights(
  members: readonly (SplitMember & { readonly shares: bigint })[],
): AllocationPart[] {
  void members
  throw new Error('not implemented')
}

/**
 * Parse a percentage string into basis points: "33.33" → 3333n, "5" → 500n.
 * Rejects (INVALID_PERCENT): negatives, more than 2 decimals, exponents,
 * empty or non-numeric strings. Takes a string so no float ever enters.
 */
export function percentToBasisPoints(percent: string): bigint {
  void percent
  throw new Error('not implemented')
}

/** Percentage split. The basis points must total 10000n (PERCENT_NOT_100). */
export function percentWeights(
  members: readonly (SplitMember & { readonly percent: string })[],
): AllocationPart[] {
  void members
  throw new Error('not implemented')
}

/**
 * Exact split. Each `amountMinor` >= 0n; they must sum to `totalMinor`
 * (EXACT_SUM_MISMATCH).
 */
export function exactWeights(
  totalMinor: MinorUnits,
  members: readonly (SplitMember & { readonly amountMinor: MinorUnits })[],
): AllocationPart[] {
  void totalMinor
  void members
  throw new Error('not implemented')
}
