/**
 * Currency conversion in exact rational arithmetic, with one rounding.
 *
 * A rate means "1 unit of FROM = rate units of TO", in major units, like the
 * FM data's `exchangeRate` and the UI's "1 JPY = 0.0067 USD". It is parsed
 * from a decimal string into a fraction (num / den); nothing is rounded
 * until convertMinor turns the final fraction into minor units, using
 * round-half-even.
 *
 * Signed amounts are supported (net balances, reversals). Half-even is
 * symmetric: convert(-x) = -convert(x).
 *
 * Successive conversions (a group rebased twice) compose with multiplyRates
 * before converting, so no intermediate result is ever rounded.
 */
import { minorUnits, type CurrencyCode } from './currencies'
import { MAX_ABS_AMOUNT_MINOR, parseDecimal } from './decimal'
import { MoneyInputError } from './errors'

/** An exact fraction num / den, always reduced, with den > 0n. */
export interface Rational {
  readonly num: bigint
  readonly den: bigint
}

/** Rate input bounds: at most 12 decimals, 9 integer digits, 24 chars. */
export const MAX_RATE_DECIMALS = 12
export const MAX_RATE_INTEGER_DIGITS = 9
export const MAX_RATE_LENGTH = 24

const abs = (n: bigint) => (n < 0n ? -n : n)

function gcd(a: bigint, b: bigint): bigint {
  a = abs(a)
  b = abs(b)
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

function rational(num: bigint, den: bigint): Rational {
  if (den === 0n) throw new RangeError('zero denominator')
  if (den < 0n) [num, den] = [-num, -den]
  const g = gcd(num, den)
  return g > 1n ? { num: num / g, den: den / g } : { num, den }
}

/**
 * Parse a rate string: "0.0067" → 67/10000. Must be > 0, a plain decimal
 * (no sign, exponent or spaces), within the bounds above.
 */
export function parseRate(input: string): Rational {
  if (input.length > MAX_RATE_LENGTH) throw new MoneyInputError('TOO_LONG')
  const { coefficient, scale } = parseDecimal(input, {
    maxScale: MAX_RATE_DECIMALS,
    allowNegative: false,
  })
  if (input.split('.')[0].length > MAX_RATE_INTEGER_DIGITS) {
    throw new MoneyInputError('TOO_LONG', 'rate integer part too long')
  }
  if (coefficient <= 0n) throw new MoneyInputError('RATE_NOT_POSITIVE')
  return rational(coefficient, 10n ** BigInt(scale))
}

/** Compose two rates exactly: (A→B) × (B→C) = A→C. */
export function multiplyRates(a: Rational, b: Rational): Rational {
  return rational(a.num * b.num, a.den * b.den)
}

/** The reverse rate, exactly: A→B becomes B→A. */
export function invertRate(rate: Rational): Rational {
  return rational(rate.den, rate.num)
}

/**
 * The factor that maps FROM minor units to TO minor units:
 * rate × 10^(exponent(TO) − exponent(FROM)). The exponent difference may be
 * negative (KWD → JPY), which multiplies the denominator instead.
 */
export function minorUnitFactor(
  rate: Rational,
  from: CurrencyCode,
  to: CurrencyCode,
): Rational {
  const diff = minorUnits(to) - minorUnits(from)
  return diff >= 0
    ? rational(rate.num * 10n ** BigInt(diff), rate.den)
    : rational(rate.num, rate.den * 10n ** BigInt(-diff))
}

/**
 * num / den rounded to the nearest integer; exact halves go to the even
 * neighbour (2.5 → 2, 3.5 → 4, -2.5 → -2). `den` must be > 0n.
 */
export function roundHalfEven(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new RangeError('den must be > 0n')
  const negative = num < 0n
  const magnitude = negative ? -num : num
  let quotient = magnitude / den
  const twiceRemainder = (magnitude % den) * 2n
  if (
    twiceRemainder > den ||
    (twiceRemainder === den && quotient % 2n === 1n)
  ) {
    quotient += 1n
  }
  return negative ? -quotient : quotient
}

function checkAmount(amountMinor: bigint): bigint {
  if (abs(amountMinor) > MAX_ABS_AMOUNT_MINOR) {
    throw new MoneyInputError('AMOUNT_OUT_OF_RANGE')
  }
  return amountMinor
}

/**
 * Convert an amount in FROM minor units to TO minor units: the one place a
 * converted amount is rounded (half-even). Both the input and the result
 * must stay within ±MAX_ABS_AMOUNT_MINOR (AMOUNT_OUT_OF_RANGE).
 */
export function convertMinor(
  amountMinor: bigint,
  rate: Rational,
  from: CurrencyCode,
  to: CurrencyCode,
): bigint {
  checkAmount(amountMinor)
  const factor = minorUnitFactor(rate, from, to)
  return checkAmount(roundHalfEven(amountMinor * factor.num, factor.den))
}
