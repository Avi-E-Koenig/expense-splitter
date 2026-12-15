/**
 * Same-currency pairs. Converting USD to USD uses a rate of exactly 1:
 * no provider rate, no manual rate, nothing to look up or warn about.
 * This matches the #48 check (currency = fx_quote_ccy ⇒ fx_rate = 1).
 */
import { parseCurrency, type CurrencyCode } from '../money/currencies'
import { rateStatus, type RateStatus, type SnapshotTimes } from './policy'

export const IDENTITY_RATE = '1'

/** '1' when from = to, else null (a market or manual rate is needed). */
export function identityRate(
  from: CurrencyCode,
  to: CurrencyCode,
): typeof IDENTITY_RATE | null {
  parseCurrency(from)
  parseCurrency(to)
  return from === to ? IDENTITY_RATE : null
}

/**
 * What the entry form needs for a pair: 'identity' (no rate at all) or the
 * stored snapshot's status (fresh, stale, or missing: manual required).
 */
export function pairRateStatus(
  from: CurrencyCode,
  to: CurrencyCode,
  snapshot: SnapshotTimes | null | undefined,
  now: Date,
): RateStatus | 'identity' {
  if (identityRate(from, to) !== null) return 'identity'
  return rateStatus(snapshot, now)
}
