import { minorUnits, type CurrencyCode } from './currencies'

/**
 * An amount the currency accepts, for error text: 1250 (JPY), 12.50 (USD)
 * or 12.500 (KWD). A fixed "12.50" would itself be invalid in JPY (#121).
 */
export function amountExample(currency: CurrencyCode): string {
  const digits = minorUnits(currency)
  return digits === 0 ? '1250' : `12.${'50'.padEnd(digits, '0')}`
}

/** "Enter an amount like 12.50.", with the currency's own example. */
export function amountExampleMessage(currency: CurrencyCode): string {
  return `Enter an amount like ${amountExample(currency)}.`
}
