import fc from 'fast-check'
import {
  convertMinor,
  invertRate,
  minorUnitFactor,
  multiplyRates,
  parseRate,
  roundHalfEven,
  type Rational,
} from './convert'
import {
  MINOR_UNITS,
  SUPPORTED_CURRENCIES,
  type CurrencyCode,
} from './currencies'
import { MAX_ABS_AMOUNT_MINOR, decimalToString } from './decimal'
import { MoneyInputError, type MoneyInputErrorCode } from './errors'

const abs = (n: bigint) => (n < 0n ? -n : n)

function codeOf(fn: () => unknown): MoneyInputErrorCode | undefined {
  try {
    fn()
  } catch (error) {
    if (error instanceof MoneyInputError) return error.code
    throw error
  }
  return undefined
}

// Any valid rate string: 1 to 12 decimals of precision, up to 9 integer
// digits, from 0.000000000001 up to 999999999.999999999999.
const rateText = fc
  .tuple(fc.bigInt({ min: 1n, max: 10n ** 21n - 1n }), fc.nat({ max: 12 }))
  .map(([coefficient, scale]) => decimalToString(coefficient, scale))
  .filter((text) => text.split('.')[0].length <= 9)
// Tiny rates, the precision edge: 0.000000000001 to 0.000001.
const tinyRateText = fc
  .bigInt({ min: 1n, max: 1_000_000n })
  .map((coefficient) => decimalToString(coefficient, 12))
const currency = fc.constantFrom(...SUPPORTED_CURRENCIES)
const amount = fc.bigInt({
  min: -MAX_ABS_AMOUNT_MINOR,
  max: MAX_ABS_AMOUNT_MINOR,
})

describe('parseRate', () => {
  it('parses a decimal string into a reduced fraction', () => {
    expect(parseRate('0.0067')).toEqual({ num: 67n, den: 10000n })
    expect(parseRate('1.08')).toEqual({ num: 27n, den: 25n })
    expect(parseRate('150')).toEqual({ num: 150n, den: 1n })
    expect(parseRate('0.000000000001')).toEqual({ num: 1n, den: 10n ** 12n })
  })

  it.each([
    ['0', 'RATE_NOT_POSITIVE'],
    ['0.000', 'RATE_NOT_POSITIVE'],
    ['-1', 'NEGATIVE_NOT_ALLOWED'],
    ['1e-7', 'INVALID_DECIMAL'],
    [' 1.08', 'INVALID_DECIMAL'],
    ['0.0000000000001', 'TOO_MANY_DECIMALS'],
    ['1234567890', 'TOO_LONG'],
    ['1'.repeat(25), 'TOO_LONG'],
    // Characters are code points: 13 emoji are 26 UTF-16 units but 13
    // characters, so they are not a decimal rather than too long.
    ['😀'.repeat(13), 'INVALID_DECIMAL'],
    ['😀'.repeat(25), 'TOO_LONG'],
  ])('rejects %j (%s)', (input, code) => {
    expect(codeOf(() => parseRate(input))).toBe(code)
  })
})

describe('roundHalfEven', () => {
  it.each([
    [5n, 2n, 2n], // 2.5 → 2
    [7n, 2n, 4n], // 3.5 → 4
    [-5n, 2n, -2n],
    [-7n, 2n, -4n],
    [251n, 100n, 3n], // 2.51 → 3
    [249n, 100n, 2n],
    [6n, 3n, 2n], // exact
    [0n, 7n, 0n],
  ])('%s / %s → %s', (num, den, expected) => {
    expect(roundHalfEven(num, den)).toBe(expected)
  })

  it('rejects a denominator that is not positive', () => {
    expect(() => roundHalfEven(1n, 0n)).toThrow(RangeError)
    expect(() => roundHalfEven(1n, -2n)).toThrow(RangeError)
  })

  const num = fc.bigInt({ min: -(10n ** 30n), max: 10n ** 30n })
  const den = fc.bigInt({ min: 1n, max: 10n ** 20n })

  it('is within half a unit of the exact value', () => {
    fc.assert(
      fc.property(num, den, (n, d) => {
        expect(abs(roundHalfEven(n, d) * d - n) * 2n <= d).toBe(true)
      }),
    )
  })

  it('is symmetric around zero and monotonic', () => {
    fc.assert(
      fc.property(num, num, den, (a, b, d) => {
        expect(roundHalfEven(-a, d)).toBe(-roundHalfEven(a, d))
        const [lo, hi] = a <= b ? [a, b] : [b, a]
        expect(roundHalfEven(lo, d) <= roundHalfEven(hi, d)).toBe(true)
      }),
    )
  })

  it('sends exact ties to the even neighbour and near-ties to the nearer', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        (q, half) => {
          const d = half * 2n
          const tie = q * d + half // exactly q + 0.5
          const rounded = roundHalfEven(tie, d)
          expect(rounded % 2n).toBe(0n)
          expect(rounded === q || rounded === q + 1n).toBe(true)
          expect(roundHalfEven(tie - 1n, d)).toBe(q) // just below the tie
          expect(roundHalfEven(tie + 1n, d)).toBe(q + 1n) // just above
        },
      ),
    )
  })
})

describe('minorUnitFactor', () => {
  const r = parseRate('2.5')

  it('scales by the exponent difference in either direction', () => {
    expect(minorUnitFactor(r, 'USD', 'EUR')).toEqual({ num: 5n, den: 2n })
    expect(minorUnitFactor(r, 'JPY', 'USD')).toEqual({ num: 250n, den: 1n })
    expect(minorUnitFactor(r, 'USD', 'JPY')).toEqual({ num: 1n, den: 40n })
    expect(minorUnitFactor(r, 'KWD', 'JPY')).toEqual({ num: 1n, den: 400n })
    expect(minorUnitFactor(r, 'JPY', 'KWD')).toEqual({ num: 2500n, den: 1n })
  })
})

describe('convertMinor', () => {
  it('converts the FM sample rates exactly', () => {
    // exp_001: ¥84,000 at 0.0067 = $562.80
    expect(convertMinor(84000n, parseRate('0.0067'), 'JPY', 'USD')).toBe(56280n)
    // exp_013: €96.00 at 1.08 = $103.68
    expect(convertMinor(9600n, parseRate('1.08'), 'EUR', 'USD')).toBe(10368n)
  })

  it('rounds once, half-even, across 0/2/3-decimal pairs', () => {
    // ¥1 at 0.005 = $0.005 → tie → $0.00 (0 is even)
    expect(convertMinor(1n, parseRate('0.005'), 'JPY', 'USD')).toBe(0n)
    // ¥3 at 0.005 = $0.015 → tie → $0.02
    expect(convertMinor(3n, parseRate('0.005'), 'JPY', 'USD')).toBe(2n)
    // 1.005 KWD at 480.5 = ¥482.9025 → ¥483
    expect(convertMinor(1005n, parseRate('480.5'), 'KWD', 'JPY')).toBe(483n)
    // $0.01 at 0.3071 = 0.003071 KWD → 0.003 KWD
    expect(convertMinor(1n, parseRate('0.3071'), 'USD', 'KWD')).toBe(3n)
    // signed: -$0.015-equivalent rounds to -0.02 (symmetric)
    expect(convertMinor(-3n, parseRate('0.005'), 'JPY', 'USD')).toBe(-2n)
  })

  it('converts the largest transaction amount exactly', () => {
    // 999,999,999,999,999 is still below 2^53; see the next test for above.
    expect(
      convertMinor(MAX_ABS_AMOUNT_MINOR, parseRate('1'), 'USD', 'EUR'),
    ).toBe(MAX_ABS_AMOUNT_MINOR)
  })

  it('keeps intermediates above 2^53 exact', () => {
    // 999999999999999 × 123 ≈ 1.23e17 > 2^53 before dividing by 10^12:
    // exactly 122999.999999999877 → 123000.
    expect(
      convertMinor(
        MAX_ABS_AMOUNT_MINOR,
        parseRate('0.000000000123'),
        'USD',
        'USD',
      ),
    ).toBe(123000n)
    // 999,999,999,999.999 KWD at 480.5 = ¥480,499,999,999,999.5195:
    // a near-tie only exact arithmetic gets right (product ≈ 4.8e18).
    expect(
      convertMinor(MAX_ABS_AMOUNT_MINOR, parseRate('480.5'), 'KWD', 'JPY'),
    ).toBe(480500000000000n)
    expect(
      convertMinor(-MAX_ABS_AMOUNT_MINOR, parseRate('480.5'), 'KWD', 'JPY'),
    ).toBe(-480500000000000n)
  })

  it('composing before converting differs from rounding each step (rebase)', () => {
    // $0.01 at 0.5 then at 3: rounding each step gives 0.5 → 0 (half-even)
    // → 0; composing first gives 1 × 1.5 = 1.5 → 2.
    const half = parseRate('0.5')
    const three = parseRate('3')
    const stepwise = convertMinor(
      convertMinor(1n, half, 'USD', 'USD'),
      three,
      'USD',
      'USD',
    )
    expect(stepwise).toBe(0n)
    expect(convertMinor(1n, multiplyRates(half, three), 'USD', 'USD')).toBe(2n)
  })

  it('rejects amounts and results outside the bounds', () => {
    expect(
      codeOf(() =>
        convertMinor(MAX_ABS_AMOUNT_MINOR + 1n, parseRate('1'), 'USD', 'EUR'),
      ),
    ).toBe('AMOUNT_OUT_OF_RANGE')
    expect(
      codeOf(() =>
        convertMinor(MAX_ABS_AMOUNT_MINOR, parseRate('2'), 'USD', 'EUR'),
      ),
    ).toBe('AMOUNT_OUT_OF_RANGE')
  })

  // Exact value of the conversion, as a fraction of TO minor units.
  const exact = (x: bigint, f: Rational) => ({ num: x * f.num, den: f.den })

  it('is within half a minor unit of the exact value, or out of range', () => {
    fc.assert(
      fc.property(
        amount,
        fc.oneof(rateText, tinyRateText),
        currency,
        currency,
        (x, text, from, to) => {
          const rate = parseRate(text)
          const e = exact(x, minorUnitFactor(rate, from, to))
          let result: bigint
          try {
            result = convertMinor(x, rate, from, to)
          } catch (error) {
            expect((error as MoneyInputError).code).toBe('AMOUNT_OUT_OF_RANGE')
            // Rejected only if the rounded value really exceeds the bound.
            expect(
              abs(e.num) * 2n >= (MAX_ABS_AMOUNT_MINOR * 2n + 1n) * e.den,
            ).toBe(true)
            return
          }
          expect(abs(result * e.den - e.num) * 2n <= e.den).toBe(true)
        },
      ),
    )
  })

  it('composes rates exactly, with no intermediate rounding', () => {
    fc.assert(
      fc.property(
        rateText,
        rateText,
        currency,
        currency,
        currency,
        (ab, bc, a, b, c) => {
          const rAB = parseRate(ab)
          const rBC = parseRate(bc)
          const fAB = minorUnitFactor(rAB, a, b)
          const fBC = minorUnitFactor(rBC, b, c)
          expect(minorUnitFactor(multiplyRates(rAB, rBC), a, c)).toEqual(
            multiplyRates(fAB, fBC),
          )
        },
      ),
    )
  })

  it('there and back with the inverse rate drifts by at most the rounding bound', () => {
    // y = round(x·f), z = round(y/f) ⇒ |z − x| ≤ 1/2 + 1/(2f),
    // i.e. 2·num·|z − x| ≤ num + den for f = num/den.
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }),
        fc.oneof(rateText, tinyRateText),
        currency,
        currency,
        (x, text, from, to) => {
          const rate = parseRate(text)
          const f = minorUnitFactor(rate, from, to)
          let z: bigint
          try {
            const y = convertMinor(x, rate, from, to)
            z = convertMinor(y, invertRate(rate), to, from)
          } catch (error) {
            expect((error as MoneyInputError).code).toBe('AMOUNT_OUT_OF_RANGE')
            return
          }
          expect(2n * f.num * abs(z - x) <= f.num + f.den).toBe(true)
        },
      ),
    )
  })
})

describe('rates must be positive in every public function', () => {
  const bad = [
    { num: -1n, den: 1n },
    { num: 0n, den: 1n },
    { num: 1n, den: 0n },
    { num: 1n, den: -2n },
    { num: 1, den: 1 } as unknown as Rational,
  ]
  const good = parseRate('1.5')

  it.each(bad)('rejects %p', (rate) => {
    for (const call of [
      () => convertMinor(100n, rate, 'USD', 'EUR'),
      () => minorUnitFactor(rate, 'USD', 'EUR'),
      () => multiplyRates(rate, good),
      () => multiplyRates(good, rate),
      () => invertRate(rate),
    ]) {
      expect(codeOf(call)).toBe('RATE_NOT_POSITIVE')
    }
  })

  it.each([[1.08], [null], [undefined], [{}]])(
    'parseRate rejects the non-string %p',
    (input) => {
      expect(codeOf(() => parseRate(input))).toBe('NOT_A_STRING')
    },
  )
})

/**
 * Independent oracle: works from the rate string's digits and the ISO table
 * directly (no minorUnitFactor, no gcd reduction) and rounds with floor
 * division instead of roundHalfEven's truncation.
 */
function oracle(
  x: bigint,
  rateText: string,
  from: CurrencyCode,
  to: CurrencyCode,
): bigint {
  const [whole, fraction = ''] = rateText.split('.')
  const n = x * BigInt(whole + fraction) * 10n ** BigInt(MINOR_UNITS[to])
  const d = 10n ** BigInt(fraction.length + MINOR_UNITS[from])
  let q = n / d
  if (n % d !== 0n && n < 0n) q -= 1n // floor
  const r = n - q * d // 0 <= r < d
  if (2n * r > d || (2n * r === d && q % 2n !== 0n)) q += 1n
  return q
}

function expectMatchesOracle(
  x: bigint,
  text: string,
  from: CurrencyCode,
  to: CurrencyCode,
) {
  const expected = oracle(x, text, from, to)
  if (abs(expected) > MAX_ABS_AMOUNT_MINOR) {
    expect(codeOf(() => convertMinor(x, parseRate(text), from, to))).toBe(
      'AMOUNT_OUT_OF_RANGE',
    )
  } else {
    expect(convertMinor(x, parseRate(text), from, to)).toBe(expected)
  }
}

describe('convertMinor against an independent oracle', () => {
  const amounts = [0n, 1n, -1n, 3n, 5n, 1005n, -24_50n, 123_456_789n]
  const rates = [
    '0.005',
    '0.0067',
    '0.5',
    '1',
    '1.08',
    '480.5',
    '0.000000000123',
  ]
  const pairs = SUPPORTED_CURRENCIES.flatMap((from) =>
    SUPPORTED_CURRENCIES.map((to) => [from, to] as const),
  )

  it('covers all 169 currency pairs deterministically', () => {
    expect(pairs).toHaveLength(169)
    for (const [from, to] of pairs) {
      for (const x of amounts) {
        for (const text of rates) expectMatchesOracle(x, text, from, to)
      }
    }
  })

  it('agrees on random amounts, rates and pairs (property)', () => {
    fc.assert(
      fc.property(
        amount,
        fc.oneof(rateText, tinyRateText),
        currency,
        currency,
        (x, text, from, to) => expectMatchesOracle(x, text, from, to),
      ),
      { numRuns: 1000 },
    )
  })
})
