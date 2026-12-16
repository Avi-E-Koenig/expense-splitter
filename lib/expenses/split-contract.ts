/**
 * The #10 write contract: save_expense's split arguments, their checks and
 * the snapshot's splits[].input_value. The ONE place the split wire shapes
 * live (the DB half is L1's migration; docs/ledger-writes.md, "Split
 * types", is the prose). A contract change is an edit here only.
 *
 * - An equal split sends NO split arguments: the request, and so its
 *   idempotency hash, stays byte-identical to the pre-#10 one, and an
 *   equal save works before and after the migration.
 * - Otherwise `p_split_type` plus `p_split_values`, a text[] parallel to
 *   p_participant_ids (same length, same order):
 *     exact       the expense currency's minor units, "0" allowed;
 *                 they must sum to p_amount_minor (EXACT_SUM_MISMATCH)
 *     percentage  PERCENT_PATTERN ("33.33", "0" allowed); exactly 10000
 *                 basis points, no tolerance (PERCENT_NOT_100)
 *     shares      whole numbers 0..1000
 *   with at least one non-zero weight (ZERO_TOTAL_WEIGHT). A zero-weight
 *   member is still a participant (a $0.00 share).
 * - The server reduces them to weights exactly as splitWeights does, and
 *   money.allocate splits both the amount and the group amount with them.
 */
import type { AllocationPart } from '@/lib/money/types'
import { percentToBasisPoints, PERCENT_PATTERN } from '@/lib/money/weights'
import { minorUnits, type CurrencyCode } from '@/lib/money/currencies'
import type { RpcError } from './outcome'

export const SPLIT_TYPES = ['equal', 'exact', 'percentage', 'shares'] as const
export type SplitType = (typeof SPLIT_TYPES)[number]
export const isSplitType = (v: unknown): v is SplitType =>
  (SPLIT_TYPES as readonly unknown[]).includes(v)

export const SHARES_MAX = 1000n
/** Minor units: 1..15 digits, no leading zero, or "0". */
const EXACT_PATTERN = /^(0|[1-9][0-9]{0,14})$/
const SHARES_PATTERN = /^(0|[1-9][0-9]{0,3})$/

/** The extra save_expense (and #11 update_expense) arguments. */
export interface SplitArgs {
  p_split_type?: Exclude<SplitType, 'equal'>
  p_split_values?: string[]
}

/**
 * The split types save_expense takes, from the snapshot's root
 * `capabilities.split_types`. Absent (an RPC from before #10), or anything
 * unreadable, means equal only: the form then offers exactly what it did.
 */
export function splitTypesOf(snapshot: Record<string, unknown>): SplitType[] {
  const caps = snapshot.capabilities
  const listed =
    caps && typeof caps === 'object'
      ? (caps as Record<string, unknown>).split_types
      : undefined
  if (!Array.isArray(listed)) return ['equal']
  const known = SPLIT_TYPES.filter((t) => listed.includes(t))
  return known.includes('equal') ? known : ['equal']
}

/** One participant's input, in p_participant_ids order. */
export interface SplitRow {
  id: string
  order: number
  /** What goes on the wire: minor units, a percentage or a share count. */
  value: string
}

export function splitArgs(
  type: SplitType,
  rows: readonly SplitRow[],
): SplitArgs {
  if (type === 'equal') return {}
  return { p_split_type: type, p_split_values: rows.map((r) => r.value) }
}

/** update_expense's split arguments: the type is always there. */
export interface EditSplitArgs {
  p_split_type: SplitType
  p_split_values?: string[]
}

/**
 * The split arguments for an EDIT (#11 update_expense). Unlike a save, the
 * type is always sent, 'equal' included: update_expense reads a missing
 * p_split_type as "keep equal" and refuses it on an exact, percentage or
 * shares expense (SPLIT_TYPE_NOT_EDITABLE), while an explicit 'equal'
 * converts one to equal. Equal sends no values.
 */
export function editSplitArgs(
  type: SplitType,
  rows: readonly SplitRow[],
): EditSplitArgs {
  if (type === 'equal') return { p_split_type: 'equal' }
  return { p_split_type: type, p_split_values: rows.map((r) => r.value) }
}

/**
 * Runtime shape check for the split arguments on a request object (the
 * action's network input, a stored request): both absent (equal), or a
 * non-equal type with one string value per participant. Returns how many
 * keys they take (0 or 2), or null when the shape is wrong.
 */
export function splitArgsShape(a: Record<string, unknown>): 0 | 2 | null {
  const hasType = 'p_split_type' in a
  const hasValues = 'p_split_values' in a
  if (!hasType && !hasValues) return 0
  const values = a.p_split_values
  return hasType &&
    a.p_split_type !== 'equal' &&
    isSplitType(a.p_split_type) &&
    Array.isArray(values) &&
    Array.isArray(a.p_participant_ids) &&
    values.length === a.p_participant_ids.length &&
    values.every((v) => typeof v === 'string')
    ? 2
    : null
}

/**
 * The split part of the canonical request hash: (participant, value) PAIRS
 * sorted together by participant UUID, then the two aligned arrays.
 * save_expense already hashes its participants sorted; sorting the values
 * on their own order (or leaving them unsorted) would let a reordering
 * that moves amounts between people hash the same as the original. Plain
 * code-unit order equals Postgres uuid order for canonical lowercase
 * UUIDs (see lib/money/types.ts).
 *
 * Each value is hashed as its WEIGHT, an integer string: exact as minor
 * units, percentage as basis points, shares as the count (#10, the
 * orchestrator's decision). So "33.3" and "33.30" are the same request and
 * a reformatted retry replays; input_value still stores what was typed.
 * Equal has no values. Ids are lower-cased first (Postgres prints a uuid
 * that way). Refusals, in order: a participant twice
 * (PARTICIPANTS_INVALID "duplicate": save_expense checks participants
 * before the split), values not one per participant (SPLIT_VALUES_INVALID
 * "length"), then the first bad value in input order
 * (SPLIT_VALUES_INVALID, naming the member, as splitWeights does).
 */
export function canonicalSplit(
  type: SplitType,
  participantIds: readonly string[],
  values: readonly string[],
): { participants: string[]; split_values: string[] } {
  // In save_expense's order: duplicates, then the shape, then each value in
  // input order (the first bad member is the one splitWeights names).
  const ids = participantIds.map((id) => id.toLowerCase())
  if (new Set(ids).size !== ids.length)
    throw new SplitError('PARTICIPANTS_INVALID', 'duplicate')
  if (type !== 'equal' && values.length !== participantIds.length)
    throw new SplitError('SPLIT_VALUES_INVALID', 'length')
  const pairs = ids
    .map((id, i) => ({
      id,
      weight: type === 'equal' ? '' : String(valueWeight(type, id, values[i]!)),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return {
    participants: pairs.map((p) => p.id),
    split_values: type === 'equal' ? [] : pairs.map((p) => p.weight),
  }
}

/** The refusals the split adds (22023, before the replay lookup). */
export const SPLIT_ERRORS = [
  'SPLIT_TYPE_INVALID',
  'SPLIT_VALUES_INVALID', // detail: the member id, or "length"
  'EXACT_SUM_MISMATCH', // detail: the values' sum, minor units
  'PERCENT_NOT_100', // detail: the total in basis points
  'ZERO_TOTAL_WEIGHT',
] as const
export type SplitErrorCode = (typeof SPLIT_ERRORS)[number]

export class SplitError extends Error {
  constructor(
    /** PARTICIPANTS_INVALID: canonicalSplit's duplicate check. */
    readonly code: SplitErrorCode | 'PARTICIPANTS_INVALID',
    readonly detail?: string,
  ) {
    super(code)
    this.name = 'SplitError'
  }
}

/**
 * One value's weight, or SPLIT_VALUES_INVALID naming the member: exact
 * minor units, percentage basis points (at most 10000), shares
 * 0..SHARES_MAX.
 */
function valueWeight(
  type: Exclude<SplitType, 'equal'>,
  id: string,
  value: string,
): bigint {
  switch (type) {
    case 'exact':
      if (EXACT_PATTERN.test(value)) return BigInt(value)
      break
    case 'percentage':
      if (PERCENT_PATTERN.test(value)) {
        // One value over 100% is that member's error, not a total's.
        const bp = percentToBasisPoints(value)
        if (bp <= 10000n) return bp
      }
      break
    case 'shares':
      if (SHARES_PATTERN.test(value) && BigInt(value) <= SHARES_MAX)
        return BigInt(value)
      break
  }
  throw new SplitError('SPLIT_VALUES_INVALID', id)
}

/**
 * The server's reduction to allocate weights, in its order: per-value
 * grammar (SPLIT_VALUES_INVALID, first bad member), then the type's total
 * (EXACT_SUM_MISMATCH / PERCENT_NOT_100), then ZERO_TOTAL_WEIGHT.
 */
export function splitWeights(
  type: SplitType,
  amountMinor: bigint,
  rows: readonly SplitRow[],
): AllocationPart[] {
  const part = (r: SplitRow, weight: bigint) => ({
    id: r.id,
    order: r.order,
    weight,
  })
  if (type === 'equal') return rows.map((r) => part(r, 1n))
  const parts = rows.map((r) => part(r, valueWeight(type, r.id, r.value)))
  const total = parts.reduce((sum, p) => sum + p.weight, 0n)
  if (type === 'exact' && total !== amountMinor)
    throw new SplitError('EXACT_SUM_MISMATCH', String(total))
  if (type === 'percentage' && total !== 10000n)
    throw new SplitError('PERCENT_NOT_100', String(total))
  if (parts.every((p) => p.weight === 0n))
    throw new SplitError('ZERO_TOTAL_WEIGHT')
  return parts
}

/** A split refusal from the RPC, or null when it is some other error. */
export function splitRefusal(
  error: RpcError | null | undefined,
): { field: 'split'; code: SplitErrorCode; detail: string | undefined } | null {
  const code = error?.message
  if (!(SPLIT_ERRORS as readonly unknown[]).includes(code)) return null
  return {
    field: 'split',
    code: code as SplitErrorCode,
    detail: error?.details ?? undefined,
  }
}

/**
 * A sent split value (the wire's: exact in minor units, a percentage, a
 * share count) as the snapshot's input_value will hold it: exact in major
 * units at the currency's decimals, a percentage with trailing zeros
 * trimmed, shares as a count. Normalized through the weight, so a blank
 * (sent as 0) or a leading zero round-trips. Throws SplitError when the
 * value isn't one the server takes.
 */
export function inputValueOfWire(
  type: Exclude<SplitType, 'equal'>,
  value: string,
  currency: CurrencyCode,
): string {
  const w = valueWeight(type, '', value)
  if (type === 'shares') return String(w)
  if (type === 'percentage') {
    const fraction = String(w % 100n)
      .padStart(2, '0')
      .replace(/0+$/, '')
    return `${w / 100n}${fraction ? `.${fraction}` : ''}`
  }
  const decimals = minorUnits(currency)
  if (decimals === 0) return String(w)
  const unit = 10n ** BigInt(decimals)
  return `${w / unit}.${String(w % unit).padStart(decimals, '0')}`
}

const NUMERIC = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/

/**
 * The form's text for a stored splits[].input_value: exact (stored in major
 * units) at the currency's decimals, percentages at ≤2 dp with trailing
 * zeros trimmed, shares as a whole number. '' for equal (no input), null
 * when the stored value can't be what the form produced.
 */
export function splitInputFromSnapshot(
  type: SplitType,
  inputValue: string | null,
  currency: CurrencyCode,
): string | null {
  if (type === 'equal') return ''
  const m = inputValue === null ? null : NUMERIC.exec(inputValue)
  if (!m) return null
  const [, whole, fraction = ''] = m
  const trimmed = fraction.replace(/0+$/, '')
  if (type === 'shares') return trimmed ? null : whole
  if (type === 'percentage') {
    if (trimmed.length > 2) return null
    return trimmed ? `${whole}.${trimmed}` : whole
  }
  const decimals = minorUnits(currency)
  if (trimmed.length > decimals) return null
  return decimals === 0 ? whole : `${whole}.${trimmed.padEnd(decimals, '0')}`
}
