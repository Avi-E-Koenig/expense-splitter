import fc from 'fast-check'
import { SUPPORTED_CURRENCIES } from './currencies'
import {
  checkRange,
  MAX_ABS_AGGREGATE_MINOR,
  MAX_ABS_AMOUNT_MINOR,
  amountToString,
  decimalToString,
  parseAmount,
  parseDecimal,
  parseMinor,
} from './decimal'
import { MoneyInputError, type MoneyInputErrorCode } from './errors'

function codeOf(fn: () => unknown): MoneyInputErrorCode | undefined {
  try {
    fn()
  } catch (error) {
    if (error instanceof MoneyInputError) return error.code
    throw error
  }
  return undefined
}

describe('parseDecimal', () => {
  const strict = { maxScale: 4, allowNegative: true }

  it.each([
    ['0', 0n, 0],
    ['12.34', 1234n, 2],
    ['-0.5', -5n, 1],
    ['007', 7n, 0],
  ])('%s → %s / 10^%s', (input, coefficient, scale) => {
    expect(parseDecimal(input, strict)).toEqual({ coefficient, scale })
  })

  it.each(['', '.5', '5.', '+5', '1e3', ' 5', '5 ', '1,5', '1_000', '--1'])(
    'rejects %j',
    (input) => {
      expect(codeOf(() => parseDecimal(input, strict))).toBe('INVALID_DECIMAL')
    },
  )

  it('rejects too many decimals, too long, and negatives when not allowed', () => {
    expect(codeOf(() => parseDecimal('1.23456', strict))).toBe(
      'TOO_MANY_DECIMALS',
    )
    expect(codeOf(() => parseDecimal('1'.repeat(41), strict))).toBe('TOO_LONG')
    // Code points, not UTF-16 units: 21 emoji are 42 units, 21 characters.
    expect(codeOf(() => parseDecimal('😀'.repeat(21), strict))).toBe(
      'INVALID_DECIMAL',
    )
    expect(codeOf(() => parseDecimal('😀'.repeat(41), strict))).toBe('TOO_LONG')
    expect(
      codeOf(() => parseDecimal('-1', { maxScale: 2, allowNegative: false })),
    ).toBe('NEGATIVE_NOT_ALLOWED')
  })

  it('treats "-0" as zero even when negatives are not allowed', () => {
    expect(parseDecimal('-0', { maxScale: 2, allowNegative: false })).toEqual({
      coefficient: 0n,
      scale: 0,
    })
  })
})

describe('decimalToString', () => {
  it.each([
    [0n, 2, '0.00'],
    [5n, 2, '0.05'],
    [-5n, 3, '-0.005'],
    [4850n, 0, '4850'],
    [123456789012345678901234567890n, 2, '1234567890123456789012345678.90'],
  ])('(%s, %s) → %s', (coefficient, scale, text) => {
    expect(decimalToString(coefficient, scale)).toBe(text)
  })
})

describe('parseAmount / amountToString', () => {
  it('uses each currency’s minor units', () => {
    expect(parseAmount('24.5', 'USD')).toBe(2450n)
    expect(parseAmount('4850', 'JPY')).toBe(4850n)
    expect(parseAmount('1.005', 'KWD')).toBe(1005n)
    expect(amountToString(2450n, 'USD')).toBe('24.50')
    expect(amountToString(-1005n, 'KWD')).toBe('-1.005')
  })

  it('rejects more decimals than the currency has, instead of rounding', () => {
    expect(codeOf(() => parseAmount('1.5', 'JPY'))).toBe('TOO_MANY_DECIMALS')
    expect(codeOf(() => parseAmount('0.125', 'USD'))).toBe('TOO_MANY_DECIMALS')
  })

  it('rejects negatives unless allowed, and out-of-range amounts', () => {
    expect(codeOf(() => parseAmount('-1', 'USD'))).toBe('NEGATIVE_NOT_ALLOWED')
    expect(parseAmount('-1', 'USD', { allowNegative: true })).toBe(-100n)
    expect(codeOf(() => parseAmount('10000000000000', 'USD'))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    )
    expect(parseAmount('9999999999999.99', 'USD')).toBe(MAX_ABS_AMOUNT_MINOR)
  })

  it('round-trips every in-range amount in every currency', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -MAX_ABS_AMOUNT_MINOR, max: MAX_ABS_AMOUNT_MINOR }),
        fc.constantFrom(...SUPPORTED_CURRENCIES),
        (minor, currency) => {
          const text = amountToString(minor, currency)
          expect(parseAmount(text, currency, { allowNegative: true })).toBe(
            minor,
          )
        },
      ),
    )
  })
})

describe('parseMinor', () => {
  it('parses integer minor units sent as strings', () => {
    expect(parseMinor('2450', 'transaction')).toBe(2450n)
    expect(parseMinor('-1', 'transaction')).toBe(-1n)
    expect(codeOf(() => parseMinor('24.50', 'transaction'))).toBe(
      'TOO_MANY_DECIMALS',
    )
  })

  it('applies the transaction limit to one transaction', () => {
    expect(codeOf(() => parseMinor('1000000000000000', 'transaction'))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    )
  })

  it('parses balances above one transaction, up to the Postgres bigint max', () => {
    // Above 2^53: Number would turn 9007199254740993 into ...992.
    expect(parseMinor('9007199254740993', 'aggregate')).toBe(9007199254740993n)
    expect(parseMinor('-9223372036854775807', 'aggregate')).toBe(
      -MAX_ABS_AGGREGATE_MINOR,
    )
    expect(codeOf(() => parseMinor('9223372036854775808', 'aggregate'))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    )
  })
})

describe('the aggregate scope', () => {
  it('lets parseAmount read a balance a transaction could not hold', () => {
    expect(
      parseAmount('-90071992547409.93', 'USD', {
        allowNegative: true,
        scope: 'aggregate',
      }),
    ).toBe(-9007199254740993n)
    expect(codeOf(() => parseAmount('90071992547409.93', 'USD'))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    )
  })

  it('never limits serialising: amountToString is lossless for any bigint', () => {
    expect(amountToString(MAX_ABS_AGGREGATE_MINOR * 10n, 'USD')).toBe(
      '922337203685477580.70',
    )
  })
})

describe('non-string input is rejected before parsing', () => {
  // JSON can deliver numbers; RegExp.exec would coerce 123 to "123".
  it.each([[123], [1.5], [null], [undefined], [{}], [['1']], [10n]])(
    '%p',
    (input) => {
      expect(
        codeOf(() => parseDecimal(input, { maxScale: 2, allowNegative: true })),
      ).toBe('NOT_A_STRING')
      expect(codeOf(() => parseAmount(input, 'USD'))).toBe('NOT_A_STRING')
      expect(codeOf(() => parseMinor(input, 'aggregate'))).toBe('NOT_A_STRING')
    },
  )
})

describe('checkRange', () => {
  // A scope arrives from code, not users, so a bad one is a programming
  // error (RangeError), but it must never let an amount through unchecked.
  it.each(['bogus', 'toString', '__proto__', ''])(
    'rejects the unknown scope %j instead of passing the amount',
    (scope) => {
      expect(() => checkRange(1n, scope as never)).toThrow(RangeError)
      expect(() => parseMinor('1', scope as never)).toThrow(RangeError)
    },
  )

  it('still defaults to the transaction limit when no scope is given', () => {
    expect(checkRange(MAX_ABS_AMOUNT_MINOR)).toBe(MAX_ABS_AMOUNT_MINOR)
    expect(() => checkRange(MAX_ABS_AMOUNT_MINOR + 1n)).toThrow(
      expect.objectContaining({ code: 'AMOUNT_OUT_OF_RANGE' }),
    )
  })
})
