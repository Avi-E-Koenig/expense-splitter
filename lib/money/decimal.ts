/**
 * Decimal strings ⇄ bigint, the only way money crosses a boundary.
 *
 * BOUNDARY RULE: amounts and rates cross JSON, form and DB boundaries as
 * decimal strings ("24.50", "0.0067") or as integer minor units in a string
 * ("2450"). Parse and validate them here, at the edge. Never build money from
 * a JS number: `BigInt(someNumber)` and `Number(bigint) / 100` both lose
 * precision silently once values pass 2^53 or carry binary fractions.
 */
import { minorUnits, type CurrencyCode } from './currencies'
import { MoneyInputError } from './errors'

/** An exact decimal: value = coefficient / 10^scale. */
export interface Decimal {
  readonly coefficient: bigint
  readonly scale: number
}

/** Longest decimal string accepted at any edge (guards the regex + BigInt). */
export const MAX_DECIMAL_LENGTH = 40

/**
 * Two limits, for two kinds of value:
 * - MAX_ABS_AMOUNT_MINOR bounds ONE transaction (an expense, settlement or
 *   converted amount): 15 digits, far above any real expense, and leaves
 *   room to sum many of them.
 * - MAX_ABS_AGGREGATE_MINOR bounds totals and balances, which can exceed
 *   one transaction: the Postgres bigint maximum (2^63 − 1), so anything
 *   the database can return parses.
 * Formatting and amountToString have no limit: they are lossless for any
 * bigint.
 */
export const MAX_ABS_AMOUNT_MINOR = 999_999_999_999_999n
export const MAX_ABS_AGGREGATE_MINOR = 9_223_372_036_854_775_807n

/** Which limit a value is checked against. */
export type AmountScope = 'transaction' | 'aggregate'

const LIMITS: Record<AmountScope, bigint> = {
  transaction: MAX_ABS_AMOUNT_MINOR,
  aggregate: MAX_ABS_AGGREGATE_MINOR,
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/**
 * Whether `input` has more than `max` characters, counted as code points,
 * as PostgreSQL's char_length counts them, never as UTF-16 units: an emoji
 * is one character, not two. The SQL twins of these checks
 * (money.parse_manual_rate) must refuse the same strings with the same
 * code. Stops counting past `max`, so a huge string costs nothing extra.
 */
export function exceedsLength(input: string, max: number): boolean {
  if (input.length <= max) return false // code points <= UTF-16 units
  let n = 0
  for (const _ of input) {
    void _
    if (++n > max) return true
  }
  return false
}

/**
 * Parse a plain decimal string: optional "-", digits, optional "." and
 * digits. No "+", exponent, spaces, grouping, or bare "." forms like ".5".
 *
 * The input is typed `unknown` and checked first: JSON can hand us a
 * number, and RegExp.exec would silently coerce 123 to "123".
 *
 * "-0" (and "-0.00") is accepted on purpose, even when negatives are not
 * allowed: it is zero, and bigint has no negative zero, so it parses to 0n.
 */
export function parseDecimal(
  input: unknown,
  options: { maxScale: number; allowNegative: boolean },
): Decimal {
  if (typeof input !== 'string') throw new MoneyInputError('NOT_A_STRING')
  if (exceedsLength(input, MAX_DECIMAL_LENGTH)) {
    throw new MoneyInputError('TOO_LONG')
  }
  const match = DECIMAL.exec(input)
  if (!match)
    throw new MoneyInputError('INVALID_DECIMAL', `not a decimal: ${input}`)
  const [, sign, whole, fraction = ''] = match
  if (fraction.length > options.maxScale) {
    throw new MoneyInputError('TOO_MANY_DECIMALS')
  }
  const magnitude = BigInt(whole + fraction)
  if (sign === '-' && magnitude !== 0n && !options.allowNegative) {
    throw new MoneyInputError('NEGATIVE_NOT_ALLOWED')
  }
  return {
    coefficient: sign === '-' ? -magnitude : magnitude,
    scale: fraction.length,
  }
}

/** Exact decimal text for coefficient / 10^scale: (-1234n, 2) → "-12.34". */
export function decimalToString(coefficient: bigint, scale: number): string {
  const negative = coefficient < 0n
  const digits = (negative ? -coefficient : coefficient)
    .toString()
    .padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  const fraction = scale > 0 ? `.${digits.slice(-scale)}` : ''
  return `${negative ? '-' : ''}${whole}${fraction}`
}

/** Throw AMOUNT_OUT_OF_RANGE if |amountMinor| exceeds the scope's limit. */
export function checkRange(
  amountMinor: bigint,
  scope: AmountScope = 'transaction',
): bigint {
  // hasOwn, not LIMITS[scope]: an unknown scope reads undefined (or an
  // inherited key like "toString"), and `abs > undefined` is false, which
  // would let any amount through. A bad scope is a programming error.
  if (!Object.hasOwn(LIMITS, scope)) {
    throw new RangeError(`unknown amount scope: ${String(scope)}`)
  }
  const abs = amountMinor < 0n ? -amountMinor : amountMinor
  if (abs > LIMITS[scope]) throw new MoneyInputError('AMOUNT_OUT_OF_RANGE')
  return amountMinor
}

/**
 * A major-unit amount string to minor units: ("24.5", USD) → 2450n,
 * ("4850", JPY) → 4850n. More decimals than the currency has is an error
 * (no silent rounding). Negatives only when the caller allows them (e.g. a
 * net balance); expense amounts are not negative. `scope` picks the limit:
 * 'transaction' (default) or 'aggregate' for totals and balances.
 */
export function parseAmount(
  input: unknown,
  currency: CurrencyCode,
  options: { allowNegative?: boolean; scope?: AmountScope } = {},
): bigint {
  const exponent = minorUnits(currency)
  const { coefficient, scale } = parseDecimal(input, {
    maxScale: exponent,
    allowNegative: options.allowNegative ?? false,
  })
  return checkRange(
    coefficient * 10n ** BigInt(exponent - scale),
    options.scope ?? 'transaction',
  )
}

/**
 * Minor units to a major-unit string: (2450n, USD) → "24.50". Lossless for
 * any bigint (no limit), so balances serialise too.
 */
export function amountToString(
  amountMinor: bigint,
  currency: CurrencyCode,
): string {
  return decimalToString(amountMinor, minorUnits(currency))
}

/**
 * Integer minor units sent as a string (e.g. "2450" from a DB bigint column
 * or a JSON payload). Integers only, sign allowed. The scope is required:
 * a transaction amount and a group balance have different limits.
 */
export function parseMinor(input: unknown, scope: AmountScope): bigint {
  const { coefficient } = parseDecimal(input, {
    maxScale: 0,
    allowNegative: true,
  })
  return checkRange(coefficient, scope)
}
