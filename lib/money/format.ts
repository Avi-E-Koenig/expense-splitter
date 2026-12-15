/**
 * Lossless money display. The bigint is turned into an exact decimal string
 * first ("12345678901234567.89"), and Intl formats that string, which it
 * treats as an exact decimal (ES2023 Intl.NumberFormat). No bigint is ever
 * converted to a Number, so large values keep every digit.
 *
 * The digits always come from ISO 4217 (currencies.ts), not Intl's defaults,
 * and min = max digits means Intl never has to round anything.
 */
import { minorUnits, type CurrencyCode } from './currencies'
import { decimalToString } from './decimal'

type CurrencyDisplay = 'symbol' | 'narrowSymbol' | 'code' | 'name'

const formatters = new Map<string, Intl.NumberFormat>()

function formatter(
  currency: CurrencyCode,
  locale: string | undefined,
  currencyDisplay: CurrencyDisplay,
): Intl.NumberFormat {
  const key = `${locale ?? ''}|${currency}|${currencyDisplay}`
  let cached = formatters.get(key)
  if (!cached) {
    const digits = minorUnits(currency)
    cached = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
    formatters.set(key, cached)
  }
  return cached
}

/**
 * Format minor units for display: (123456n, 'USD', 'en-US') → "$1,234.56",
 * (123456n, 'EUR', 'de-DE') → "1.234,56 €". `locale` undefined = the
 * runtime's default locale.
 */
export function formatMoney(
  amountMinor: bigint,
  currency: CurrencyCode,
  locale?: string,
  options: { currencyDisplay?: CurrencyDisplay } = {},
): string {
  const text = decimalToString(amountMinor, minorUnits(currency))
  return formatter(
    currency,
    locale,
    options.currencyDisplay ?? 'symbol',
  ).format(text as Intl.StringNumericLiteral)
}
