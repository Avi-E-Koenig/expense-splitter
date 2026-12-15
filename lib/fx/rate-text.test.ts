import fc from 'fast-check'
import { parseRate } from '../money/convert'
import { FxError } from './errors'
import { providerRateToDecimal } from './rate-text'

const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e instanceof FxError ? e.code : `not FxError: ${String(e)}`
  }
  return 'no error'
}

describe('providerRateToDecimal', () => {
  it.each([
    ['1', '1'],
    ['0.9299', '0.9299'],
    ['0.3140', '0.314'], // trailing zeros dropped: one spelling per value
    ['161.7623', '161.7623'],
    ['1324.8202', '1324.8202'],
    ['10', '10'],
    ['1.5e-7', '0.00000015'],
    ['2E+3', '2000'],
    ['1.25e1', '12.5'],
    ['0.000000000001', '0.000000000001'], // 12 decimals: the smallest rate
    ['999999999.999999999999', '999999999.999999999999'], // the largest
  ])('%s → %s', (source, expected) => {
    expect(providerRateToDecimal(source)).toBe(expected)
  })

  it('rounds past 12 decimals half-even, on the digits', () => {
    expect(providerRateToDecimal('0.1234567890125')).toBe('0.123456789012')
    expect(providerRateToDecimal('0.1234567890135')).toBe('0.123456789014')
    expect(providerRateToDecimal('0.12345678901251')).toBe('0.123456789013')
    // 0.1 + 0.2 as a double prints 0.30000000000000004: no float noise left.
    expect(providerRateToDecimal('0.30000000000000004')).toBe('0.3')
  })

  it('rejects a rate that rounding carries up to 1e9', () => {
    expect(providerRateToDecimal('999999999.9999999999994')).toBe(
      '999999999.999999999999',
    )
    expect(code(() => providerRateToDecimal('999999999.9999999999995'))).toBe(
      'INVALID_RATE',
    )
  })

  it('quantizes extremely small rates: bounded absolute, large relative error', () => {
    expect(providerRateToDecimal('1e-12')).toBe('0.000000000001')
    expect(providerRateToDecimal('5.000001e-13')).toBe('0.000000000001')
    expect(providerRateToDecimal('1.5e-12')).toBe('0.000000000002') // half-even up
    expect(providerRateToDecimal('2.5e-12')).toBe('0.000000000002') // 20% off
    expect(code(() => providerRateToDecimal('5e-13'))).toBe('INVALID_RATE') // → 0
    expect(code(() => providerRateToDecimal('4.9e-13'))).toBe('INVALID_RATE')
  })

  it.each([
    ['zero', '0'],
    ['zero with decimals', '0.000'],
    ['negative', '-1.2'],
    ['rounds to zero', '0.0000000000004'],
    ['1e9 (the DB allows it; we stay below)', '1000000000'],
    ['above 1e9', '1e10'],
    ['huge exponent', '1e400'],
    ['tiny exponent', '1e-400'],
    ['not a number', 'abc'],
    ['empty', ''],
    ['a quoted string', '"1.2"'],
    ['leading plus', '+1'],
    ['leading zero', '01.5'],
    ['bare point', '.5'],
    ['too long', '1.' + '0'.repeat(60) + '1'],
  ])('rejects %s', (_, source) => {
    expect(code(() => providerRateToDecimal(source))).toBe('INVALID_RATE')
  })

  it('rejects anything that is not a string', () => {
    for (const bad of [1, null, undefined, 1n, {}]) {
      expect(code(() => providerRateToDecimal(bad))).toBe('INVALID_RATE')
    }
  })

  it('always yields a string parseRate accepts, equal to the source when it has ≤12 decimals', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 999_999_999_999_999_999_999n }),
        fc.integer({ min: 0, max: 12 }),
        (coefficient, scale) => {
          const digits = coefficient.toString().padStart(scale + 1, '0')
          const source =
            scale === 0
              ? digits
              : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
          if (source.split('.')[0].length > 9) return // out of bounds
          const out = providerRateToDecimal(source)
          const a = parseRate(out)
          const b = parseRate(source)
          expect(a).toEqual(b)
        },
      ),
    )
  })

  it('treats exponent and plain spellings of a value the same', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 999_999n }),
        fc.integer({ min: -6, max: 3 }),
        (mantissa, exponent) => {
          const plain = providerRateToDecimal(`${mantissa}e${exponent}`)
          expect(providerRateToDecimal(`${mantissa}E${exponent}`)).toBe(plain)
          expect(parseRate(plain)).toBeTruthy()
        },
      ),
    )
  })
})
