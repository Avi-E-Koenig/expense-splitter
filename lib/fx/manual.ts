/**
 * A rate a member types instead of the market rate ("Manual rate").
 *
 * CONTRACT with the write RPCs (#12; money.parse_manual_rate applies the
 * same grammar in SQL, pinned by test/db/fx-writes.test.ts's differential):
 * - A manual rate is stored ONLY on the expense or settlement row it was
 *   typed for (fx_source = 'manual'). It is never written to the market
 *   rate cache (fx_rates): that table is written only by the trusted
 *   refresher, so one member's typo can't change anyone else's rate.
 * - The warning below is advice, not a block: a member may knowingly use
 *   a rate far from market (cash bought at an airport kiosk).
 *
 * Direction is the same as everywhere: "1 FROM = rate TO".
 */
import { MAX_RATE_DECIMALS, parseRate, type Rational } from '../money/convert'
import { decimalToString, parseDecimal } from '../money/decimal'

/** Warn outside [0.01×, 100×] of the market rate; the bounds don't warn. */
export const FAR_FROM_MARKET_FACTOR = 100n

export interface ManualRate {
  readonly source: 'manual'
  /** Canonical decimal text ("0.920" → "0.92"), ready to store. */
  readonly text: string
  readonly rate: Rational
  /** True when beyond 0.01×–100× of the market rate given. */
  readonly farFromMarket: boolean
}

/**
 * Validate a typed rate: the same bounds as every stored rate (parseRate:
 * > 0, ≤ 12 decimals, < 1e9; throws MoneyInputError with a code the form
 * can show). `marketRate` is the cached rate text for the same pair and
 * direction, if any; with none, there is nothing to warn against.
 */
export function validateManualRate(
  input: unknown,
  marketRate?: string | null,
): ManualRate {
  const rate = parseRate(input)
  const market = marketRate == null ? null : parseRate(marketRate)
  return {
    source: 'manual',
    text: canonicalRateText(input as string),
    rate,
    farFromMarket: market !== null && isFarFrom(rate, market),
  }
}

/**
 * a/b < 1/100 or a/b > 100, in exact integers (all parts are > 0). `b` may
 * be any stored rate, the inclusive 1e9 max included.
 */
export function isFarFrom(a: Rational, b: Rational): boolean {
  const left = a.num * b.den // a/b = left / right
  const right = b.num * a.den
  return (
    left * FAR_FROM_MARKET_FACTOR < right ||
    left > right * FAR_FROM_MARKET_FACTOR
  )
}

/** "0.920" → "0.92", "007" → "7". Input already passed parseRate. */
function canonicalRateText(input: string): string {
  let { coefficient, scale } = parseDecimal(input, {
    maxScale: MAX_RATE_DECIMALS,
    allowNegative: false,
  })
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n
    scale -= 1
  }
  return decimalToString(coefficient, scale)
}
