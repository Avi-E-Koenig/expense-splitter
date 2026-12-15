import fc from 'fast-check'
import { convertMinor, parseRate } from '../money/convert'
import { decimalToString } from '../money/decimal'
import { FxError } from './errors'
import { assertNonZeroConversion, convertForNewWrite } from './nonzero'

const errorCode = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e instanceof FxError ? e.code : `other: ${String(e)}`
  }
  return 'no error'
}

describe('assertNonZeroConversion', () => {
  it('rejects a positive amount that converted to 0', () => {
    expect(errorCode(() => assertNonZeroConversion(1n, 0n))).toBe(
      'CONVERTS_TO_ZERO',
    )
  })

  it('passes anything else through', () => {
    expect(assertNonZeroConversion(1n, 1n)).toBe(1n)
    expect(assertNonZeroConversion(0n, 0n)).toBe(0n) // nothing to lose
    expect(assertNonZeroConversion(-5n, 0n)).toBe(0n) // not a new positive write
  })

  it('refuses non-bigint input', () => {
    expect(() => assertNonZeroConversion(1 as never, 0n)).toThrow(TypeError)
    expect(() => assertNonZeroConversion(1n, 0 as never)).toThrow(TypeError)
  })
})

describe('convertForNewWrite', () => {
  it('rejects 1 fils (0.001 KWD) to JPY at a rate that rounds it away', () => {
    // 0.001 KWD × 0.4 JPY/KWD = 0.0004 JPY → 0 yen.
    expect(
      errorCode(() => convertForNewWrite(1n, parseRate('0.4'), 'KWD', 'JPY')),
    ).toBe('CONVERTS_TO_ZERO')
  })

  it('converts normally otherwise', () => {
    expect(convertForNewWrite(84000n, parseRate('0.0067'), 'JPY', 'USD')).toBe(
      56280n,
    )
  })

  it('agrees with convertMinor whenever it does not throw', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        fc.bigInt({ min: 1n, max: 10n ** 6n }),
        (amount, rateMillionths) => {
          const rate = parseRate(decimalToString(rateMillionths, 6))
          const plain = convertMinor(amount, rate, 'USD', 'JPY')
          if (plain === 0n) {
            expect(
              errorCode(() => convertForNewWrite(amount, rate, 'USD', 'JPY')),
            ).toBe('CONVERTS_TO_ZERO')
          } else {
            expect(convertForNewWrite(amount, rate, 'USD', 'JPY')).toBe(plain)
          }
        },
      ),
    )
  })
})
