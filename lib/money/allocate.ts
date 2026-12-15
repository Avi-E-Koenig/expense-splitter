import { AllocationError, type Allocate, type AllocationPart } from './types'

/** Canonical lowercase UUID, as Postgres prints a `uuid` (see types.ts). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * allocate's own checks (types.ts, "Validation ownership"), in a fixed order
 * so the same bad input always reports the same code: the total, then the
 * list, then each part in input order, then the weight sum.
 * Returns the total weight.
 */
function validate(totalMinor: bigint, parts: readonly AllocationPart[]) {
  if (totalMinor < 0n) throw new AllocationError('NEGATIVE_TOTAL')
  if (parts.length === 0) throw new AllocationError('EMPTY_PARTS')

  const seen = new Set<string>()
  let totalWeight = 0n
  for (const { id, order, weight } of parts) {
    if (!UUID.test(id)) throw new AllocationError('INVALID_ID', id)
    if (seen.has(id)) throw new AllocationError('DUPLICATE_ID', id)
    seen.add(id)
    // isSafeInteger rejects NaN, ±Infinity, fractions and > 2^53 − 1.
    if (!Number.isSafeInteger(order) || order < 0) {
      throw new AllocationError('INVALID_ORDER', `${id}: ${order}`)
    }
    if (weight < 0n) throw new AllocationError('NEGATIVE_WEIGHT', id)
    totalWeight += weight
  }
  if (totalWeight === 0n) throw new AllocationError('ZERO_TOTAL_WEIGHT')
  return totalWeight
}

/** A part with the numerator of its exact share's fractional part. */
export interface RankedShare {
  readonly part: AllocationPart
  readonly remainder: bigint
}

/**
 * The sort comparator for handing out leftover units (negative = `a` first):
 * larger remainder; then, for equal remainders, the payer (only if in the
 * split with weight > 0n); then lower order; then id by code units.
 *
 * A proper comparator: compare(x, x) === 0 and the sign flips when the
 * arguments swap. Ids are unique within a call, so this is a total order:
 * the result does not depend on the input order, and sort stability
 * doesn't matter. Exported for its tests.
 */
export function compareLeftoverPriority(
  a: RankedShare,
  b: RankedShare,
  payerId: string | null,
): number {
  if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1
  const isPayer = (p: AllocationPart) => p.id === payerId && p.weight > 0n
  const payerA = isPayer(a.part)
  if (payerA !== isPayer(b.part)) return payerA ? -1 : 1
  if (a.part.order !== b.part.order) return a.part.order - b.part.order
  if (a.part.id === b.part.id) return 0
  return a.part.id < b.part.id ? -1 : 1
}

/**
 * Largest-remainder allocation. Contract and tie-break rules: see types.ts.
 *
 * Part p's exact share is totalMinor × weight / totalWeight. Everyone first
 * gets the floor of that; the few units the floors leave over then go one
 * each to the parts whose shares were cut the most.
 */
export const allocate: Allocate = (totalMinor, parts, payerId) => {
  const totalWeight = validate(totalMinor, parts)

  // 1. Floors and remainders. The remainder (total × w) mod W is the
  //    numerator of the fractional part; every one is over the same W, so
  //    remainders compare as plain integers, with no division or float.
  const shares = parts.map((part) => {
    const product = totalMinor * part.weight
    return {
      part,
      amount: product / totalWeight, // bigint division floors (all >= 0)
      remainder: product % totalWeight,
    }
  })

  // 2. What the floors left over. Each floor is short by less than 1, so
  //    this is less than the number of parts with a remainder > 0.
  let leftover = totalMinor
  for (const share of shares) leftover -= share.amount

  // 3. Rank who gets the leftover units (see compareLeftoverPriority).
  const ranked = [...shares].sort((a, b) =>
    compareLeftoverPriority(a, b, payerId),
  )

  // 4. One unit each, down the ranking. A zero-weight part has remainder 0
  //    and ranks below every part that can still take a unit.
  for (const share of ranked) {
    if (leftover === 0n) break
    share.amount += 1n
    leftover -= 1n
  }

  return new Map(shares.map((share) => [share.part.id, share.amount]))
}
