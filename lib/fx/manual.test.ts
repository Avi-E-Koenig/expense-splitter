import fc from 'fast-check'
import { MoneyInputError } from '../money/errors'
import { validateManualRate } from './manual'

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e instanceof MoneyInputError ? e.code : `other: ${String(e)}`
  }
  return 'no error'
}

describe('validateManualRate', () => {
  it('accepts a positive rate and returns it canonical, flagged manual', () => {
    expect(validateManualRate('0.920')).toEqual({
      source: 'manual',
      text: '0.92',
      rate: { num: 23n, den: 25n },
      farFromMarket: false,
    })
    expect(validateManualRate('007').text).toBe('7')
    expect(validateManualRate('999999999.999999999999').text).toBe(
      '999999999.999999999999',
    )
  })

  it.each([
    ['zero', '0', 'RATE_NOT_POSITIVE'],
    ['negative', '-1', 'NEGATIVE_NOT_ALLOWED'],
    ['13 decimals', '0.0000000000001', 'TOO_MANY_DECIMALS'],
    ['1e9', '1000000000', 'TOO_LONG'],
    ['exponent', '1e-3', 'INVALID_DECIMAL'],
    ['a number', 0.92, 'NOT_A_STRING'],
    ['empty', '', 'INVALID_DECIMAL'],
    ['grouped', '1,000', 'INVALID_DECIMAL'],
  ])('rejects %s with %s', (_, input, code) => {
    expect(codeOf(() => validateManualRate(input))).toBe(code)
  })

  it('warns only beyond 0.01×–100× of market; the bounds themselves pass', () => {
    const market = '0.92'
    const far = (rate: string) => validateManualRate(rate, market).farFromMarket
    expect(far('0.92')).toBe(false)
    expect(far('0.0092')).toBe(false) // exactly 0.01×
    expect(far('92')).toBe(false) // exactly 100×
    expect(far('0.009199999999')).toBe(true)
    expect(far('92.000000000001')).toBe(true)
    expect(far('0.0001')).toBe(true) // e.g. the pair typed backwards for JPY
  })

  it('never warns without a market rate (status missing)', () => {
    expect(validateManualRate('123456', null).farFromMarket).toBe(false)
    expect(validateManualRate('123456').farFromMarket).toBe(false)
  })

  it('rejects a malformed market rate instead of ignoring it', () => {
    expect(codeOf(() => validateManualRate('1', '-1'))).toBe(
      'NEGATIVE_NOT_ALLOWED',
    )
  })

  it('warns the same way when manual and market swap places', () => {
    const rate = fc
      .tuple(
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.integer({ min: 0, max: 6 }),
      )
      .map(([c, s]) => {
        const d = c.toString().padStart(s + 1, '0')
        return s === 0 ? d : `${d.slice(0, -s)}.${d.slice(-s)}`
      })
      .filter((t) => t.split('.')[0].length <= 9)
    fc.assert(
      fc.property(rate, rate, (a, b) => {
        expect(validateManualRate(a, b).farFromMarket).toBe(
          validateManualRate(b, a).farFromMarket,
        )
      }),
    )
  })
})
