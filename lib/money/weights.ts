/**
 * Split types reduced to integer weights for `allocate` (Avi implements these).
 *
 * Every split type becomes `AllocationPart[]`, so one algorithm (allocate)
 * does all rounding:
 * - equal:   weight 1n for each included member.
 * - shares:  weight = the member's share count. Whole shares only: the spec
 *            ("Alice: 2 shares, Bob: 1 share") and the FM data use integers.
 * - percent: weight = basis points, parsed from a strict decimal string
 *            ("33.33" → 3333n, "30" → 3000n); the total must be exactly
 *            10000n (100.00%).
 * - exact:   weight = the member's amount in the expense's ORIGINAL currency
 *            (minor units). See exactWeights for why that matters on rebase.
 *
 * Validation ownership: these functions check only their split type's own
 * inputs. Empty lists, duplicate or malformed ids, bad `order` and a zero
 * total weight are allocate's checks (see types.ts); the output of every
 * function here always goes through allocate.
 *
 * Invalid input throws `AllocationError` with the matching code.
 */
import type { AllocationPart, MinorUnits, SplitMember } from './types'

/** Equal split among the included members: weight 1n each. No checks. */
export function equalWeights(
  members: readonly SplitMember[],
): AllocationPart[] {
  void members
  throw new Error('not implemented')
}

/** Shares split. `shares` must be >= 0n (INVALID_SHARES otherwise). */
export function sharesWeights(
  members: readonly (SplitMember & { readonly shares: bigint })[],
): AllocationPart[] {
  void members
  throw new Error('not implemented')
}

/**
 * The domain grammar for a percentage, frozen:
 *   ^(0|[1-9]\d{0,2})(\.\d{1,2})?$
 * Accepted: "0", "5", "30", "33.33", "0.5", "100", "100.00".
 * Rejected (INVALID_PERCENT): ".5", "5.", "005", "-5", "+5", "1e2", "",
 * " 5", "5 ", "33.333", "1,5", "1000".
 * Any one value up to 999.99 parses; the 100.00 cap comes from the total
 * check in percentWeights. Normalising what a user typed (trimming spaces,
 * "5." → "5", a decimal comma) is the UI's job, before this function.
 */
export const PERCENT_PATTERN = /^(0|[1-9]\d{0,2})(\.\d{1,2})?$/

/** Parse a percentage string into basis points: "33.33" → 3333n. */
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
 * Exact split, entered in the expense's original currency.
 *
 * - `originalTotalMinor` (the expense amount as entered) must be > 0n
 *   (NON_POSITIVE_EXPENSE_TOTAL): an expense of zero is not valid.
 * - Each `amountMinor` must be >= 0n (NEGATIVE_EXACT_AMOUNT); 0n is fine
 *   (the driver who pays nothing).
 * - The amounts must sum to `originalTotalMinor` (EXACT_SUM_MISMATCH).
 *
 * The weights are those original amounts, so their total is always > 0n.
 * Allocating the original total gives the amounts back unchanged; allocating
 * a converted total (a rebase) splits it in the same proportions, and a
 * converted total of 0n is valid: allocate returns 0n for everyone.
 */
export function exactWeights(
  originalTotalMinor: MinorUnits,
  members: readonly (SplitMember & { readonly amountMinor: MinorUnits })[],
): AllocationPart[] {
  void originalTotalMinor
  void members
  throw new Error('not implemented')
}
