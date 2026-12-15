import { MoneyInputError } from './errors'

/**
 * Supported currencies and their ISO 4217 minor units (decimal places).
 *
 * Source: ISO 4217 List One, published 2026-09-17 by SIX, the ISO 4217
 * maintenance agency:
 * https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml
 * (field CcyMnrUnts).
 *
 * The first 10 are the spec's minimum list. KRW (0) and KWD/BHD (3) are
 * added so every exponent the money code must handle (0, 2, 3) is a real,
 * selectable currency.
 *
 * We use ISO's value, not Intl's (CLDR display digits): they differ for 16
 * ISO currencies (e.g. HUF and IDR: ISO 2, CLDR 0; IQD: ISO 3, CLDR 0).
 * None of the 13 below differ today, but stored amounts follow ISO, and
 * format.ts passes these digits to Intl explicitly.
 */
export const MINOR_UNITS = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
  CAD: 2,
  AUD: 2,
  CHF: 2,
  CNY: 2,
  INR: 2,
  MXN: 2,
  KRW: 0,
  KWD: 3,
  BHD: 3,
} as const satisfies Record<string, 0 | 2 | 3>

export type CurrencyCode = keyof typeof MINOR_UNITS

export const SUPPORTED_CURRENCIES = Object.keys(MINOR_UNITS) as CurrencyCode[]

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && Object.hasOwn(MINOR_UNITS, value)
}

/** Validate a currency code from outside (form, JSON, DB). */
export function parseCurrency(value: unknown): CurrencyCode {
  if (typeof value !== 'string') throw new MoneyInputError('NOT_A_STRING')
  if (!isCurrencyCode(value)) {
    throw new MoneyInputError('UNSUPPORTED_CURRENCY', `unsupported: ${value}`)
  }
  return value
}

/** Decimal places of the currency's minor unit: USD → 2, JPY → 0. */
export function minorUnits(currency: CurrencyCode): 0 | 2 | 3 {
  return MINOR_UNITS[currency]
}
