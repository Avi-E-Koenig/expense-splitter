/**
 * A provider rate, as the exact text of a JSON number, to the decimal
 * string the money code stores: "0.3140" → "0.314", "1.5e-7" → "0.00000015".
 *
 * Why text, not a number: ExchangeRate-API sends rates as JSON numbers.
 * JSON.parse would turn "0.0067" into the nearest double, and printing that
 * back is not guaranteed to give the provider's digits. provider.ts reads
 * each rate's source text (JSON.parse reviver `context.source`) and passes
 * it here, so no rate ever goes through floating point.
 *
 * Bounds match lib/money parseRate: > 0, at most 12 decimals, at most 9
 * integer digits (so < 1e9). More than 12 decimals is rounded half-even on
 * the digits (changes the rate by at most 5e-13); a rate that rounds to 0
 * is rejected.
 *
 * Deliberate gap: the DB check (#48) allows exactly 1e9; we stop just
 * below it, the same as parseRate. No real rate between supported
 * currencies is anywhere near either bound.
 */
import { MAX_RATE_DECIMALS, parseRate, roundHalfEven } from '../money/convert'
import { decimalToString } from '../money/decimal'
import { FxError } from './errors'

/** A JSON number literal, sign included so a negative fails by name. */
const JSON_NUMBER = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/
/** Longest source text accepted (real ones are ~12 chars). */
const MAX_SOURCE_LENGTH = 40
/** Exponents past this cannot give a rate within the bounds. */
const MAX_ABS_EXPONENT = 30

export function providerRateToDecimal(source: unknown): string {
  if (typeof source !== 'string' || source.length > MAX_SOURCE_LENGTH) {
    throw new FxError('INVALID_RATE')
  }
  const match = JSON_NUMBER.exec(source)
  if (!match) throw new FxError('INVALID_RATE')
  const [, sign, whole, fraction = '', exponentText = '0'] = match
  if (sign === '-') throw new FxError('INVALID_RATE')
  const exponent = Number(exponentText) // a small integer, not money
  if (Math.abs(exponent) > MAX_ABS_EXPONENT) throw new FxError('INVALID_RATE')

  // value = coefficient / 10^scale, exactly.
  let coefficient = BigInt(whole + fraction)
  let scale = fraction.length - exponent
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale)
    scale = 0
  }
  if (scale > MAX_RATE_DECIMALS) {
    coefficient = roundHalfEven(
      coefficient,
      10n ** BigInt(scale - MAX_RATE_DECIMALS),
    )
    scale = MAX_RATE_DECIMALS
  }
  // One spelling per value: drop trailing fractional zeros.
  while (scale > 0 && coefficient !== 0n && coefficient % 10n === 0n) {
    coefficient /= 10n
    scale -= 1
  }
  if (coefficient <= 0n) throw new FxError('INVALID_RATE')

  const text = decimalToString(coefficient, scale)
  try {
    parseRate(text) // the same bounds the money code enforces
  } catch {
    throw new FxError('INVALID_RATE')
  }
  return text
}
