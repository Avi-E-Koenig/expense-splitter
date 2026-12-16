/**
 * Cross rates, the TS mirror of `money.cross_rate` (docs/fx.md §3).
 *
 * It exists ONLY for the differential test (test/db/fx-writes.test.ts),
 * as convert and allocate are tested against their SQL ports. The app
 * never computes a cross rate itself: the preview and every write use the
 * rate `fx_pair` returns, so they can't disagree.
 *
 * Both legs are stored provider rates, base USD ("1 USD = leg X"), in the
 * stored domain: > 0, ≤ 1e9, at most 12 decimals. Each is an integer over
 * 10^12 (from = a / 10^12, to = b / 10^12), so A→B = b / a, rounded ONCE,
 * half-even, to 12 decimals: round(b × 10^12 / a). Integers only.
 *
 * A rounded rate of 0 or above 1e9 is no rate (null, `missing`), never a
 * clamped one. Exactly 1e9 is a rate.
 */
import { roundHalfEven } from '../money/convert'
import { decimalToString, parseDecimal } from '../money/decimal'
import { MoneyInputError } from '../money/errors'

/** 10^12: a stored rate's denominator (12 decimals). */
export const RATE_SCALE = 10n ** 12n
/** The largest stored rate, 1e9, as an integer over RATE_SCALE. */
const MAX_RATE_SCALED = 10n ** 9n * RATE_SCALE

/**
 * A stored leg as an integer over 10^12, with money.cross_rate's checks in
 * its order: RATE_NOT_POSITIVE (≤ 0), TOO_MANY_DECIMALS (> 12),
 * TOO_LONG (> 1e9). Not-a-decimal input is the parser's INVALID_DECIMAL
 * (SQL can't receive one: numeric parsing fails first).
 */
function scaledLeg(leg: unknown): bigint {
  // Scale is checked after the sign, as in SQL: parse with room to spare
  // (parseDecimal's 40-character cap bounds it anyway).
  const { coefficient, scale } = parseDecimal(leg, {
    maxScale: 40,
    allowNegative: true,
  })
  if (coefficient <= 0n) throw new MoneyInputError('RATE_NOT_POSITIVE')
  if (scale > 12) throw new MoneyInputError('TOO_MANY_DECIMALS')
  const scaled = coefficient * 10n ** BigInt(12 - scale)
  if (scaled > MAX_RATE_SCALED) throw new MoneyInputError('TOO_LONG')
  return scaled
}

/** Canonical decimal text, as Postgres prints trim_scale(): "0.5", "7". */
function canonical(scaled: bigint): string {
  return decimalToString(scaled, 12).replace(/\.?0+$/, '')
}

/**
 * The rate for 1 FROM = rate TO from the two USD legs, as canonical
 * decimal text, or null when the rounded rate is unusable.
 */
export function crossRate(fromUsd: unknown, toUsd: unknown): string | null {
  const a = scaledLeg(fromUsd)
  const b = scaledLeg(toUsd)
  const rounded = roundHalfEven(b * RATE_SCALE, a)
  if (rounded === 0n || rounded > MAX_RATE_SCALED) return null
  return canonical(rounded)
}
