import { crossRate } from './cross'
import { MoneyInputError } from '../money/errors'

const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof MoneyInputError) return e.code
    throw e
  }
  return 'ok'
}

describe('crossRate', () => {
  it('is to / from, rounded once, half-even, to 12 decimals', () => {
    expect(crossRate('1', '0.5')).toBe('0.5')
    expect(crossRate('3', '1')).toBe('0.333333333333')
    expect(crossRate('3', '2')).toBe('0.666666666667')
    // 2.5e-12 rounds to the even 2e-12; round() would give 3e-12.
    expect(crossRate('8', '0.00000000002')).toBe('0.000000000002')
    // 1.5e-12 rounds up to the even 2e-12.
    expect(crossRate('8', '0.000000000012')).toBe('0.000000000002')
  })

  it('a USD leg of 1 gives the other leg exactly, or its rounded inverse', () => {
    expect(crossRate('1', '149.123456789012')).toBe('149.123456789012')
    expect(crossRate('149.5', '1')).toBe('0.006688963211')
  })

  it('canonical text: no trailing zeros', () => {
    expect(crossRate('2.000', '4.000')).toBe('2')
    expect(crossRate('1', '1000000000')).toBe('1000000000')
  })

  it('null for a rate that rounds to 0 or exceeds 1e9; exactly 1e9 is a rate', () => {
    expect(crossRate('1000000000', '0.000000000001')).toBeNull()
    expect(crossRate('0.000000000001', '1')).toBeNull()
    expect(crossRate('0.000000000001', '0.001')).toBe('1000000000')
    expect(crossRate('0.000000000001', '0.001000000001')).toBeNull()
  })

  it("rejects legs outside the stored domain with money.cross_rate's codes", () => {
    expect(code(() => crossRate('0', '1'))).toBe('RATE_NOT_POSITIVE')
    expect(code(() => crossRate('1', '-2'))).toBe('RATE_NOT_POSITIVE')
    // The sign is checked before the scale, as in SQL.
    expect(code(() => crossRate('-0.0000000000001', '1'))).toBe(
      'RATE_NOT_POSITIVE',
    )
    expect(code(() => crossRate('1', '0.0000000000001'))).toBe(
      'TOO_MANY_DECIMALS',
    )
    expect(code(() => crossRate('1000000000.000000000001', '1'))).toBe(
      'TOO_LONG',
    )
    expect(code(() => crossRate('1', 1))).toBe('NOT_A_STRING')
    expect(code(() => crossRate('1e3', '1'))).toBe('INVALID_DECIMAL')
  })
})
