import {
  MINOR_UNITS,
  SUPPORTED_CURRENCIES,
  isCurrencyCode,
  minorUnits,
  parseCurrency,
} from './currencies'
import { MoneyInputError } from './errors'

describe('currencies', () => {
  it('covers the spec’s 10 currencies, plus 0- and 3-decimal ones', () => {
    for (const code of [
      'USD',
      'EUR',
      'GBP',
      'JPY',
      'CAD',
      'AUD',
      'CHF',
      'CNY',
      'INR',
      'MXN',
    ]) {
      expect(SUPPORTED_CURRENCIES).toContain(code)
    }
    expect(new Set(Object.values(MINOR_UNITS))).toEqual(new Set([0, 2, 3]))
  })

  it('returns ISO 4217 minor units', () => {
    expect(minorUnits('USD')).toBe(2)
    expect(minorUnits('JPY')).toBe(0)
    expect(minorUnits('KRW')).toBe(0)
    expect(minorUnits('KWD')).toBe(3)
    expect(minorUnits('BHD')).toBe(3)
  })

  it('validates codes from outside, case-sensitively', () => {
    expect(parseCurrency('EUR')).toBe('EUR')
    expect(isCurrencyCode('eur')).toBe(false)
    // Inherited object keys are not currencies.
    expect(isCurrencyCode('toString')).toBe(false)
    expect(() => parseCurrency('XYZ')).toThrow(MoneyInputError)
  })

  it.each([[840], [null], [undefined], [{}], [['USD']]])(
    'rejects the non-string %p',
    (input) => {
      expect(isCurrencyCode(input)).toBe(false)
      expect(() => parseCurrency(input)).toThrow(
        expect.objectContaining({ code: 'NOT_A_STRING' }),
      )
    },
  )
})
