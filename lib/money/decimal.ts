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
 * Largest absolute amount in minor units: 15 digits. Fits a Postgres bigint
 * with room to sum many of them, and is far above any real expense.
 */
export const MAX_ABS_AMOUNT_MINOR = 999_999_999_999_999n

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/**
 * Parse a plain decimal string: optional "-", digits, optional "." and
 * digits. No "+", exponent, spaces, grouping, or bare "." forms like ".5".
 */
export function parseDecimal(
  input: string,
  options: { maxScale: number; allowNegative: boolean },
): Decimal {
  if (input.length > MAX_DECIMAL_LENGTH) throw new MoneyInputError('TOO_LONG')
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

function checkRange(amountMinor: bigint): bigint {
  const abs = amountMinor < 0n ? -amountMinor : amountMinor
  if (abs > MAX_ABS_AMOUNT_MINOR)
    throw new MoneyInputError('AMOUNT_OUT_OF_RANGE')
  return amountMinor
}

/**
 * A major-unit amount string to minor units: ("24.5", USD) → 2450n,
 * ("4850", JPY) → 4850n. More decimals than the currency has is an error
 * (no silent rounding). Negatives only when the caller allows them (e.g. a
 * net balance); expense amounts are not negative.
 */
export function parseAmount(
  input: string,
  currency: CurrencyCode,
  options: { allowNegative?: boolean } = {},
): bigint {
  const exponent = minorUnits(currency)
  const { coefficient, scale } = parseDecimal(input, {
    maxScale: exponent,
    allowNegative: options.allowNegative ?? false,
  })
  return checkRange(coefficient * 10n ** BigInt(exponent - scale))
}

/** Minor units to a major-unit string: (2450n, USD) → "24.50". */
export function amountToString(
  amountMinor: bigint,
  currency: CurrencyCode,
): string {
  return decimalToString(checkRange(amountMinor), minorUnits(currency))
}

/**
 * Integer minor units sent as a string (e.g. "2450" from a DB bigint column
 * or a JSON payload). Integers only, sign allowed.
 */
export function parseMinor(input: string): bigint {
  const { coefficient } = parseDecimal(input, {
    maxScale: 0,
    allowNegative: true,
  })
  return checkRange(coefficient)
}
