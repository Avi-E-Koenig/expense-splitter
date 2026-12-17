/**
 * Display text for rates: the rate with its direction, how fresh it is,
 * and currency names for screen readers. The app's copy is English; the
 * locale only changes number and relative-time formatting.
 *
 * Rates are formatted from their decimal string (Intl treats a string as
 * an exact decimal), never via a JS number, so every digit shown is real.
 */
import { MoneyInputError } from '../money/errors'
import { parseCurrency, type CurrencyCode } from '../money/currencies'
import type { RateStatus } from './policy'
import { isStoredRate, type FxSource } from './write-contract'

/** English names for when Intl.DisplayNames is missing or has no data. */
export const FALLBACK_CURRENCY_NAMES: Record<CurrencyCode, string> = {
  USD: 'US Dollar',
  EUR: 'Euro',
  GBP: 'British Pound',
  JPY: 'Japanese Yen',
  CAD: 'Canadian Dollar',
  AUD: 'Australian Dollar',
  CHF: 'Swiss Franc',
  CNY: 'Chinese Yuan',
  INR: 'Indian Rupee',
  MXN: 'Mexican Peso',
  KRW: 'South Korean Won',
  KWD: 'Kuwaiti Dinar',
  BHD: 'Bahraini Dinar',
}

/** "USD" → "US Dollar". For aria-labels and <abbr title>. */
export function currencyName(code: CurrencyCode, locale = 'en'): string {
  parseCurrency(code)
  try {
    const name = new Intl.DisplayNames([locale], { type: 'currency' }).of(code)
    if (name && name !== code) return name
  } catch {
    // no Intl.DisplayNames, or a bad locale: use the fallback
  }
  return FALLBACK_CURRENCY_NAMES[code]
}

function rateNumber(rate: string, locale: string): string {
  // Only a valid stored rate gets displayed (the stored domain: a server
  // rate may be exactly 1e9, which the entry rule refuses).
  if (!isStoredRate(rate)) throw new MoneyInputError('RATE_NOT_POSITIVE')
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 12, // a rate's maximum: nothing is rounded
  }).format(rate as Intl.StringNumericLiteral)
}

/** "1 USD = 0.9299 EUR": what 1 FROM buys in TO. */
export function formatRate(
  from: CurrencyCode,
  to: CurrencyCode,
  rate: string,
  locale = 'en',
): string {
  parseCurrency(from)
  parseCurrency(to)
  const one = new Intl.NumberFormat(locale).format(1)
  return `${one} ${from} = ${rateNumber(rate, locale)} ${to}`
}

/** The same rate spelled out for screen readers: "1 US Dollar equals 0.9299 Euro". */
export function rateLabel(
  from: CurrencyCode,
  to: CurrencyCode,
  rate: string,
  locale = 'en',
): string {
  const one = new Intl.NumberFormat(locale).format(1)
  return `${one} ${currencyName(from, locale)} equals ${rateNumber(rate, locale)} ${currencyName(to, locale)}`
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "3 hours ago", "yesterday". A future time (clock skew) reads as now. */
function ago(then: Date, now: Date, locale: string): string {
  const age = Math.max(0, now.getTime() - then.getTime())
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (age < HOUR) return format.format(-Math.floor(age / MINUTE), 'minute')
  if (age < 2 * DAY) return format.format(-Math.floor(age / HOUR), 'hour')
  return format.format(-Math.floor(age / DAY), 'day')
}

/**
 * The freshness line under a rate. `providerUpdatedAt` is required for
 * fresh and stale (there is a snapshot), ignored for missing.
 */
export function freshnessText(
  status: RateStatus,
  providerUpdatedAt: Date | null,
  now: Date,
  locale = 'en',
): string {
  if (status === 'missing') {
    return 'No market rate available. Enter a manual rate.'
  }
  if (
    !(providerUpdatedAt instanceof Date) ||
    Number.isNaN(providerUpdatedAt.getTime()) ||
    !(now instanceof Date) ||
    Number.isNaN(now.getTime())
  ) {
    throw new RangeError('providerUpdatedAt and now must be valid Dates')
  }
  const when = ago(providerUpdatedAt, now, locale)
  if (status === 'fresh') return `Market rate, updated ${when}`
  if (status === 'stale') return `Outdated: market rate from ${when}`
  throw new RangeError(`unknown rate status: ${String(status)}`)
}

/**
 * Where a saved rate came from (docs/fx.md §7, Details): "Market rate of
 * <date>", "Manual rate", "Sample data". The provider's time is shown as
 * a UTC date, the same on server and client.
 */
export function savedSourceText(
  fx: { source: FxSource | null; providerTs: string | null },
  locale = 'en',
): string {
  if (fx.source === 'manual') return 'Manual rate'
  if (fx.source === 'seed') return 'Sample data'
  if (!fx.providerTs) return 'Market rate'
  const day = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(fx.providerTs))
  return `Market rate of ${day}`
}
