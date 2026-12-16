// Differential tests (#6): the SQL port in schema `money` must give exactly
// what the TS reference in lib/money/ gives, for the same input: the same
// amounts, or the same rejection code. fast-check generates the inputs; on
// a mismatch it shrinks to a minimal case.
//
// Domain: SQL takes bigint (−2^63 … 2^63 − 1), so totals, weights, orders
// and amounts are generated in that range. TS-only inputs (NaN or
// fractional orders, ids containing NUL, which Postgres text can't hold)
// stay in lib/money's own tests.
import fc from 'fast-check'
import type { DatabaseError } from 'pg'
import { allocate } from '@/lib/money/allocate'
import { convertMinor, multiplyRates, parseRate } from '@/lib/money/convert'
import {
  MINOR_UNITS,
  SUPPORTED_CURRENCIES,
  type CurrencyCode,
} from '@/lib/money/currencies'
import { checkRange, type AmountScope } from '@/lib/money/decimal'
import { MoneyInputError } from '@/lib/money/errors'
import { roundHalfEven } from '@/lib/money/convert'
import { AllocationError, type AllocationPart } from '@/lib/money/types'
import { pool } from './pool'

const NUM_RUNS = 400

const I64_MIN = -(2n ** 63n)
const I64_MAX = 2n ** 63n - 1n
const MAX_TX = 999_999_999_999_999n
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/** What either side produced: a value, or the code it was rejected with. */
type Outcome<T> = { ok: T } | { error: string }

function tsOutcome<T>(fn: () => T): Outcome<T> {
  try {
    return { ok: fn() }
  } catch (error) {
    if (error instanceof AllocationError || error instanceof MoneyInputError) {
      return { error: error.code }
    }
    throw error
  }
}

/**
 * Our functions reject with errcode 22023 and the TS code as the message
 * (22004 for the SQL-only NULL_INPUT). Anything else (a cast overflow, a syntax error) is reported with its
 * SQLSTATE, so it can never equal a TS outcome and shows up as a mismatch.
 */
async function sqlOutcome<T>(fn: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: await fn() }
  } catch (error) {
    const { code, message } = error as DatabaseError
    if ((code === '22023' || code === '22004') && /^[A-Z_]+$/.test(message)) {
      return { error: message }
    }
    if (code) return { error: `SQLSTATE ${code}: ${message}` }
    throw error
  }
}

// ------------------------------------------------------------- allocate

type Part = { id: string; weight: bigint; order: bigint }

/** Amounts by id, sorted by id, so the two sides compare as plain data. */
const byId = (entries: Iterable<[string, bigint]>) =>
  [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

function tsAllocate(total: bigint, parts: Part[], payer: string | null) {
  // order travels as a bigint so values past 2^53 reach SQL exactly; TS
  // gets the nearest Number, which is unsafe on both sides of 2^53 alike.
  const tsParts: AllocationPart[] = parts.map((p) => ({
    id: p.id,
    weight: p.weight,
    order: Number(p.order),
  }))
  return tsOutcome(() => byId(allocate(total, tsParts, payer)))
}

function sqlAllocate(total: bigint, parts: Part[], payer: string | null) {
  return sqlOutcome(async () => {
    const { rows } = await pool.query<{ id: string; amount_minor: string }>(
      `select id, amount_minor::text
         from money.allocate(
           $1::bigint,
           coalesce(
             (select array_agg(
                       row(t.id, t.weight, t.sort_order)::money.allocation_part
                       order by t.n)
                from unnest($2::text[], $3::bigint[], $4::bigint[])
                     with ordinality as t(id, weight, sort_order, n)),
             '{}'::money.allocation_part[]),
           $5::text)`,
      [
        total.toString(),
        parts.map((p) => p.id),
        parts.map((p) => p.weight.toString()),
        parts.map((p) => p.order.toString()),
        payer,
      ],
    )
    return byId(rows.map((r) => [r.id, BigInt(r.amount_minor)]))
  })
}

// Fixed ids that differ at the first, a middle and the last character, so
// the final tie-break (id by code units / bytes) is exercised.
const POOL_IDS = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-00000000000a',
  '00000000-0000-4000-8000-000000000010',
  '0000000a-0000-4000-8000-000000000000',
  'a0000000-0000-4000-8000-000000000000',
  'ffffffff-ffff-4fff-bfff-ffffffffffff',
] as const

const canonicalId = fc.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
)
const validId = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...POOL_IDS) },
  { weight: 1, arbitrary: canonicalId },
)
// Near misses Postgres's uuid type would accept but the contract rejects,
// plus arbitrary text. No NUL: Postgres text cannot hold it.
const invalidId = fc.oneof(
  canonicalId.map((id) => id.toUpperCase()),
  canonicalId.map((id) => `${id}\n`),
  canonicalId.map((id) => `{${id}}`),
  canonicalId.map((id) => id.replaceAll('-', '')),
  fc.string({ maxLength: 40 }).filter((s) => !s.includes('\0')),
)

// Small weights and totals make equal remainders (ties) common; big ones
// reach the bigint edges, where total × weight overflows bigint.
const weight = fc.oneof(
  { weight: 4, arbitrary: fc.bigInt({ min: 0n, max: 5n }) },
  { weight: 1, arbitrary: fc.bigInt({ min: 0n, max: I64_MAX }) },
  { weight: 1, arbitrary: fc.constantFrom(0n, 1n, I64_MAX) },
)
const total = fc.oneof(
  { weight: 4, arbitrary: fc.bigInt({ min: 0n, max: 1000n }) },
  { weight: 1, arbitrary: fc.bigInt({ min: 0n, max: I64_MAX }) },
  { weight: 1, arbitrary: fc.constantFrom(0n, MAX_TX, I64_MAX) },
)
const order = fc.oneof(
  { weight: 4, arbitrary: fc.bigInt({ min: 0n, max: 3n }) },
  { weight: 1, arbitrary: fc.constantFrom(0n, MAX_SAFE) },
)

const validParts = fc.uniqueArray(fc.record({ id: validId, weight, order }), {
  selector: (p) => p.id,
  minLength: 1,
  maxLength: 8,
})
// Anything goes: duplicates, bad ids, negative weights, out-of-range
// orders, empty lists. Checks the rejection codes and their order.
const anyParts = fc.array(
  fc.record({
    id: fc.oneof({ weight: 4, arbitrary: validId }, invalidId),
    weight: fc.oneof(
      { weight: 4, arbitrary: weight },
      fc.bigInt({ min: I64_MIN, max: -1n }),
    ),
    order: fc.oneof(
      { weight: 4, arbitrary: order },
      fc.constantFrom(-1n, MAX_SAFE + 1n, I64_MIN, I64_MAX),
    ),
  }),
  { maxLength: 6 },
)

const allocateInput = fc
  .tuple(
    fc.oneof(
      { weight: 3, arbitrary: total },
      fc.bigInt({ min: I64_MIN, max: -1n }),
    ),
    fc.oneof({ weight: 4, arbitrary: validParts }, anyParts),
  )
  .chain(([t, parts]) =>
    fc.record({
      total: fc.constant(t),
      parts: fc.constant(parts),
      // The payer: in the parts (any weight), absent, or not a member.
      payer: fc.oneof(
        {
          weight: 3,
          arbitrary:
            parts.length > 0
              ? fc.constantFrom(...parts.map((p) => p.id))
              : fc.constant(null),
        },
        { weight: 1, arbitrary: fc.constant(null) },
        { weight: 1, arbitrary: validId },
      ),
    }),
  )

describe('money.allocate matches lib/money allocate', () => {
  it('gives the same amounts, or the same rejection, for generated input', async () => {
    await fc.assert(
      fc.asyncProperty(allocateInput, async ({ total, parts, payer }) => {
        const sql = await sqlAllocate(total, parts, payer)
        expect(sql).toEqual(tsAllocate(total, parts, payer))
      }),
      { numRuns: NUM_RUNS },
    )
  })

  const [a, b, c] = POOL_IDS
  const equal = (ids: readonly string[], w = 1n, o = 0n) =>
    ids.map((id) => ({ id, weight: w, order: o }))

  it.each([
    ['payer takes the leftover unit', 100n, equal([a, b, c]), c],
    ['no payer: id breaks the tie', 100n, equal([c, b, a]), null],
    [
      'zero-weight payer gets 0, no unit',
      1n,
      [...equal([a, b]), { id: c, weight: 0n, order: 0n }],
      c,
    ],
    [
      'lower order beats id',
      2n,
      [{ id: a, weight: 1n, order: 5n }, ...equal([b, c], 1n, 1n)],
      null,
    ],
    ['total × weight past bigint', I64_MAX, equal([a, b, c], I64_MAX), null],
    ['zero total', 0n, equal([a, b]), a],
    ['order 2^53 − 1 is valid', 1n, equal([a, b], 1n, MAX_SAFE), null],
    ['order 2^53 is not', 1n, equal([a], 1n, MAX_SAFE + 1n), null],
    ['uppercase id is invalid', 1n, equal([a.toUpperCase()]), null],
    ['empty parts', 1n, [], null],
    ['duplicate id', 1n, equal([a, a]), null],
    ['negative total', -1n, equal([a]), null],
    ['zero total weight', 1n, equal([a, b], 0n), null],
    // a: 1 × 2 / 3 → remainder 2; payer b: 1 × 1 / 3 → remainder 1.
    [
      'larger remainder beats the payer',
      1n,
      [
        { id: a, weight: 2n, order: 0n },
        { id: b, weight: 1n, order: 0n },
      ],
      b,
    ],
  ] as const)('boundary: %s', async (_, t, parts, payer) => {
    const input = parts as Part[]
    expect(await sqlAllocate(t, input, payer)).toEqual(
      tsAllocate(t, input, payer),
    )
  })

  // Several faults at once: both sides must report the same, first one.
  const bad = 'NOT-A-UUID'
  it.each([
    ['NEGATIVE_TOTAL before EMPTY_PARTS', -1n, []],
    [
      'NEGATIVE_TOTAL before a bad part',
      -1n,
      [{ id: bad, weight: -1n, order: -1n }],
    ],
    [
      'DUPLICATE_ID at part 2 before INVALID_ID at part 3',
      1n,
      [...equal([a, a]), ...equal([bad])],
    ],
    [
      'INVALID_ID at part 1 before DUPLICATE_ID',
      1n,
      [...equal([bad]), ...equal([a, a])],
    ],
    [
      'INVALID_ORDER before NEGATIVE_WEIGHT in one part',
      1n,
      [{ id: a, weight: -1n, order: -1n }],
    ],
    [
      'NEGATIVE_WEIGHT at part 1 before INVALID_ID at part 2',
      1n,
      [{ id: a, weight: -1n, order: 0n }, ...equal([bad])],
    ],
    ['DUPLICATE_ID before ZERO_TOTAL_WEIGHT', 1n, equal([a, a], 0n)],
  ] as const)('precedence: %s', async (_, t, parts) => {
    const input = parts as Part[]
    const ts = tsAllocate(t, input, null)
    expect(ts).toHaveProperty('error')
    expect(await sqlAllocate(t, input, null)).toEqual(ts)
  })
})

// -------------------------------------------------------------- convert

type Rate = { num: bigint; den: bigint }

function sqlConvert(
  amount: bigint,
  rate: Rate,
  from: CurrencyCode,
  to: CurrencyCode,
) {
  return sqlOutcome(async () => {
    const { rows } = await pool.query<{ result: string }>(
      'select money.convert($1::bigint, $2::numeric, $3::numeric, $4, $5)::text as result',
      [amount.toString(), rate.num.toString(), rate.den.toString(), from, to],
    )
    return BigInt(rows[0].result)
  })
}

const tsConvert = (
  amount: bigint,
  rate: Rate,
  from: CurrencyCode,
  to: CurrencyCode,
) => tsOutcome(() => convertMinor(amount, rate, from, to))

const currency = fc.constantFrom(...SUPPORTED_CURRENCIES)

// Rates as users and the FX feed give them: decimal strings within
// parseRate's bounds (≤ 9 integer digits, ≤ 12 decimals).
const rateString = fc
  .tuple(
    fc.bigInt({ min: 0n, max: 999_999_999n }),
    fc.bigInt({ min: 0n, max: 10n ** 12n - 1n }),
    fc.integer({ min: 0, max: 12 }),
  )
  .map(([whole, fraction, scale]) =>
    scale === 0
      ? whole.toString()
      : `${whole}.${(fraction % 10n ** BigInt(scale)).toString().padStart(scale, '0')}`,
  )
  .filter((s) => /[1-9]/.test(s))
const parsedRate = rateString.map(parseRate)
const rate: fc.Arbitrary<Rate> = fc.oneof(
  { weight: 4, arbitrary: parsedRate },
  // Rebased twice: composed rates, num and den well past bigint.
  {
    weight: 2,
    arbitrary: fc
      .tuple(parsedRate, parsedRate, parsedRate)
      .map(([x, y, z]) => multiplyRates(multiplyRates(x, y), z)),
  },
  // Exact halves: 1/2, 1/1 (USD → JPY turns …50 cents into .5 yen).
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      { num: 1n, den: 2n },
      { num: 1n, den: 1n },
      { num: 3n, den: 2n },
    ),
  },
  // Not reduced, and invalid (RATE_NOT_POSITIVE).
  {
    weight: 1,
    arbitrary: fc.record({
      num: fc.bigInt({ min: -5n, max: 10n }),
      den: fc.bigInt({ min: -5n, max: 10n }),
    }),
  },
)
const amount = fc.oneof(
  { weight: 3, arbitrary: fc.bigInt({ min: -100_000n, max: 100_000n }) },
  { weight: 2, arbitrary: fc.bigInt({ min: -MAX_TX, max: MAX_TX }) },
  { weight: 1, arbitrary: fc.bigInt({ min: I64_MIN, max: I64_MAX }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom(
      -MAX_TX,
      MAX_TX,
      -MAX_TX - 1n,
      MAX_TX + 1n,
      I64_MIN,
      I64_MAX,
      0n,
      50n,
      -50n,
      150n,
      -150n,
      250n,
    ),
  },
)

describe('money.convert matches lib/money convertMinor', () => {
  it('gives the same amount, or the same rejection, for generated input', async () => {
    await fc.assert(
      fc.asyncProperty(
        amount,
        rate,
        currency,
        currency,
        async (x, r, from, to) => {
          expect(await sqlConvert(x, r, from, to)).toEqual(
            tsConvert(x, r, from, to),
          )
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })

  it.each([
    ['2.5 → 2 (half to even)', 250n, { num: 1n, den: 1n }, 'USD', 'JPY'],
    ['3.5 → 4', 350n, { num: 1n, den: 1n }, 'USD', 'JPY'],
    ['−2.5 → −2 (symmetric)', -250n, { num: 1n, den: 1n }, 'USD', 'JPY'],
    [
      '0.005 KWD → 0 JPY (3 → 0 decimals)',
      5n,
      { num: 1n, den: 1n },
      'KWD',
      'JPY',
    ],
    ['JPY → KWD scales up', 7n, { num: 1n, den: 3n }, 'JPY', 'KWD'],
    [
      'amount × num past bigint',
      MAX_TX,
      { num: 4_800_000n, den: 1_000_000_000_000_000n },
      'USD',
      'USD',
    ],
    ['amount at +limit', MAX_TX, { num: 1n, den: 1n }, 'USD', 'EUR'],
    ['amount at −limit', -MAX_TX, { num: 1n, den: 1n }, 'USD', 'EUR'],
    ['amount past the limit', MAX_TX + 1n, { num: 1n, den: 1n }, 'USD', 'EUR'],
    ['amount −2^63', I64_MIN, { num: 1n, den: 1n }, 'USD', 'EUR'],
    ['result past the limit', MAX_TX, { num: 2n, den: 1n }, 'USD', 'EUR'],
    ['zero rate', 100n, { num: 0n, den: 1n }, 'USD', 'EUR'],
    ['negative rate', 100n, { num: -1n, den: 1n }, 'USD', 'EUR'],
    ['zero denominator', 100n, { num: 1n, den: 0n }, 'USD', 'EUR'],
  ] as const)('boundary: %s', async (_, x, r, from, to) => {
    expect(await sqlConvert(x, r, from, to)).toEqual(tsConvert(x, r, from, to))
  })

  // Every ordered pair of the 13 currencies: exponent differences −3 … +3,
  // halves, negatives and both limits.
  const pairs = SUPPORTED_CURRENCIES.flatMap((from) =>
    SUPPORTED_CURRENCIES.map((to) => [from, to] as const),
  )
  const pairAmounts = [
    0n,
    1n,
    -1n,
    5n,
    50n,
    -150n,
    250n,
    12_345n,
    MAX_TX,
    -MAX_TX,
  ]
  const pairRates: Rate[] = [
    { num: 1n, den: 1n },
    { num: 67n, den: 10_000n },
    { num: 3n, den: 2n },
    { num: 1_234_567n, den: 1_000n },
  ]
  it(`agrees on all ${pairs.length} currency pairs`, async () => {
    expect(pairs).toHaveLength(169)
    for (const [from, to] of pairs) {
      const cases = pairAmounts.flatMap((x) =>
        pairRates.map((r) => [x, r] as const),
      )
      const sql = await Promise.all(
        cases.map(([x, r]) => sqlConvert(x, r, from, to)),
      )
      const ts = cases.map(([x, r]) => tsConvert(x, r, from, to))
      expect({ from, to, sql }).toEqual({ from, to, sql: ts })
    }
  })

  it('reports AMOUNT_OUT_OF_RANGE before RATE_NOT_POSITIVE, like TS', async () => {
    const r = { num: 0n, den: 0n }
    const ts = tsConvert(MAX_TX + 1n, r, 'USD', 'EUR')
    expect(ts).toEqual({ error: 'AMOUNT_OUT_OF_RANGE' })
    expect(await sqlConvert(MAX_TX + 1n, r, 'USD', 'EUR')).toEqual(ts)
  })

  it('converts a composed rate once, not once per step', async () => {
    // 1.50 USD → JPY → USD at 1:1 each way. In two steps the yen rounds
    // (1.5 → 2) and the round trip gives 2.00; the composed rate gives
    // 1.50 back. Rebases must compose rates (multiplyRates), not chain
    // conversions; SQL agrees with TS on both paths.
    const one = { num: 1n, den: 1n }
    const composed = multiplyRates(one, one)
    const tsStep = convertMinor(
      convertMinor(150n, one, 'USD', 'JPY'),
      one,
      'JPY',
      'USD',
    )
    const sqlYen = await sqlConvert(150n, one, 'USD', 'JPY')
    if (!('ok' in sqlYen)) throw new Error('step 1 rejected')
    expect(await sqlConvert(sqlYen.ok, one, 'JPY', 'USD')).toEqual({
      ok: tsStep,
    })
    expect(tsStep).toBe(200n)
    expect(await sqlConvert(150n, composed, 'USD', 'USD')).toEqual(
      tsConvert(150n, composed, 'USD', 'USD'),
    )
    expect(tsConvert(150n, composed, 'USD', 'USD')).toEqual({ ok: 150n })
  })
})

// --------------------------------------------- the helpers convert uses

describe('money.round_half_even matches roundHalfEven', () => {
  it('rounds every generated fraction the same way', async () => {
    const big = 2n ** 130n
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.bigInt({ min: -50n, max: 50n }),
          fc.bigInt({ min: -big, max: big }),
        ),
        fc.oneof(
          fc.bigInt({ min: 1n, max: 10n }),
          fc.bigInt({ min: 1n, max: big }),
        ),
        async (num, den) => {
          const { rows } = await pool.query<{ r: string }>(
            'select money.round_half_even($1::numeric, $2::numeric)::text as r',
            [num.toString(), den.toString()],
          )
          expect(BigInt(rows[0].r)).toBe(roundHalfEven(num, den))
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })

  // Exactly half, one below and one above, with numerators far past
  // bigint: q + 1/2 for even and odd q, both signs.
  const den = 2n ** 80n
  const nearTies = [10n ** 30n, 10n ** 30n + 1n].flatMap((q) =>
    [-1n, 0n, 1n].flatMap((d) => {
      const num = q * den + den / 2n + d
      return [num, -num]
    }),
  )
  it.each(nearTies.map((n) => [n.toString()]))(
    'rounds %s / 2^80 like TS',
    async (num) => {
      const { rows } = await pool.query<{ r: string }>(
        'select money.round_half_even($1::numeric, $2::numeric)::text as r',
        [num, den.toString()],
      )
      expect(BigInt(rows[0].r)).toBe(roundHalfEven(BigInt(num), den))
    },
  )
})

describe('money.check_range matches checkRange', () => {
  const sqlCheck = (x: bigint, scope: AmountScope) =>
    sqlOutcome(async () => {
      const { rows } = await pool.query<{ r: string }>(
        'select money.check_range($1::numeric, $2)::text as r',
        [x.toString(), scope],
      )
      return BigInt(rows[0].r)
    })
  const tsCheck = (x: bigint, scope: AmountScope) =>
    tsOutcome(() => checkRange(x, scope))
  const scope = fc.constantFrom<AmountScope>('transaction', 'aggregate')

  it('accepts and rejects the same generated amounts', async () => {
    const edges = [MAX_TX, I64_MAX].flatMap((m) => [m, m + 1n, -m, -m - 1n])
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constantFrom(...edges),
          fc.bigInt({ min: -(2n ** 70n), max: 2n ** 70n }),
        ),
        scope,
        async (x, s) => {
          expect(await sqlCheck(x, s)).toEqual(tsCheck(x, s))
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })

  it('rejects −2^63 as an aggregate, though bigint holds it', async () => {
    expect(await sqlCheck(I64_MIN, 'aggregate')).toEqual({
      error: 'AMOUNT_OUT_OF_RANGE',
    })
    expect(tsCheck(I64_MIN, 'aggregate')).toEqual({
      error: 'AMOUNT_OUT_OF_RANGE',
    })
  })
})

describe('money.minor_units matches MINOR_UNITS', () => {
  it('lists the same currencies with the same minor units', async () => {
    const { rows } = await pool.query<{ code: string; units: number }>(
      'select code, money.minor_units(code) as units from unnest($1::text[]) as code',
      [SUPPORTED_CURRENCIES],
    )
    expect(Object.fromEntries(rows.map((r) => [r.code, r.units]))).toEqual(
      MINOR_UNITS,
    )
  })

  it.each(['XXX', 'usd', '', 'US D'])('rejects %j', async (code) => {
    const outcome = await sqlOutcome(() =>
      pool.query('select money.minor_units($1)', [code]),
    )
    expect(outcome).toEqual({ error: 'UNSUPPORTED_CURRENCY' })
  })
})

// ------------------------------------------------- SQL-only rejections

// Inputs TS's bigint types can't express: numeric NaN, ±Infinity and
// fractions, and nulls. NULL_INPUT comes before every other check;
// NOT_AN_INTEGER guards the casts; rate parts say RATE_NOT_POSITIVE, as
// TS's checkRate does for anything that isn't a positive bigint.
describe('SQL-only rejections', () => {
  const call = (sql: string, params: unknown[]) =>
    sqlOutcome(async () => (await pool.query(sql, params)).rows)
  const convert =
    'select money.convert($1::bigint, $2::numeric, $3::numeric, $4, $5)'
  const nonFinite = ['NaN', 'Infinity', '-Infinity']

  it.each([...nonFinite, '1.5', '0', '-1'])(
    'convert: rate num %s is RATE_NOT_POSITIVE',
    async (num) => {
      expect(await call(convert, ['100', num, '1', 'USD', 'EUR'])).toEqual({
        error: 'RATE_NOT_POSITIVE',
      })
    },
  )

  it.each([...nonFinite, '0.5', '0'])(
    'convert: rate den %s is RATE_NOT_POSITIVE',
    async (den) => {
      expect(await call(convert, ['100', '1', den, 'USD', 'EUR'])).toEqual({
        error: 'RATE_NOT_POSITIVE',
      })
    },
  )

  it.each([0, 1, 2, 3, 4])(
    'convert: null argument %i is NULL_INPUT',
    async (i) => {
      const args: (string | null)[] = ['100', '1', '1', 'USD', 'EUR']
      args[i] = null
      expect(await call(convert, args)).toEqual({ error: 'NULL_INPUT' })
    },
  )

  it('convert: NULL_INPUT comes before every other check', async () => {
    // Amount out of range and a bad rate, but the currency is null.
    expect(
      await call(convert, [(MAX_TX + 1n).toString(), '0', '1', 'USD', null]),
    ).toEqual({ error: 'NULL_INPUT' })
  })

  it.each([...nonFinite, '1.5', '-0.5'])(
    'check_range: %s is NOT_AN_INTEGER',
    async (x) => {
      expect(
        await call('select money.check_range($1::numeric, $2)', [
          x,
          'aggregate',
        ]),
      ).toEqual({ error: 'NOT_AN_INTEGER' })
    },
  )

  it.each([
    [null, 'transaction'],
    ['1', null],
  ])('check_range(%s, %s) is NULL_INPUT', async (x, scope) => {
    expect(
      await call('select money.check_range($1::numeric, $2)', [x, scope]),
    ).toEqual({ error: 'NULL_INPUT' })
  })

  it.each([
    ['5.5', '2'],
    ['NaN', '2'],
    ['Infinity', '2'],
    ['5', 'Infinity'],
    ['5', '2.5'],
    ['5', 'NaN'],
  ])('round_half_even(%s, %s) is NOT_AN_INTEGER', async (num, den) => {
    expect(
      await call('select money.round_half_even($1::numeric, $2::numeric)', [
        num,
        den,
      ]),
    ).toEqual({ error: 'NOT_AN_INTEGER' })
  })

  it.each([
    [null, '2'],
    ['5', null],
  ])('round_half_even(%s, %s) is NULL_INPUT', async (num, den) => {
    expect(
      await call('select money.round_half_even($1::numeric, $2::numeric)', [
        num,
        den,
      ]),
    ).toEqual({ error: 'NULL_INPUT' })
  })

  it('minor_units(null) is NULL_INPUT', async () => {
    expect(await call('select money.minor_units($1)', [null])).toEqual({
      error: 'NULL_INPUT',
    })
  })

  const a = POOL_IDS[0]
  it.each([
    [
      'a null total',
      `select * from money.allocate(null, array[row('${a}', 1, 0)]::money.allocation_part[], null)`,
    ],
    ['null parts', 'select * from money.allocate(1, null, null)'],
    [
      'a null part',
      `select * from money.allocate(1, array[row('${a}', 1, 0), null]::money.allocation_part[], null)`,
    ],
    [
      'a null id',
      'select * from money.allocate(1, array[row(null, 1, 0)]::money.allocation_part[], null)',
    ],
    [
      'a null weight',
      `select * from money.allocate(1, array[row('${a}', null, 0)]::money.allocation_part[], null)`,
    ],
    [
      'a null order',
      `select * from money.allocate(1, array[row('${a}', 1, null)]::money.allocation_part[], null)`,
    ],
    // Precedence: a negative total and a bad id come first in TS's order,
    // but the null later in the list still wins.
    [
      'nulls before NEGATIVE_TOTAL',
      `select * from money.allocate(-1, array[row('BAD', 1, 0), row('${a}', null, 0)]::money.allocation_part[], null)`,
    ],
  ])('allocate: %s is NULL_INPUT', async (_, sql) => {
    expect(await call(sql, [])).toEqual({ error: 'NULL_INPUT' })
  })

  it('allocate: a null payer is allowed', async () => {
    expect(
      await call(
        `select * from money.allocate(1, array[row('${a}', 1, 0)]::money.allocation_part[], null)`,
        [],
      ),
    ).toEqual({
      ok: [{ id: a, amount_minor: '1' }],
    })
  })
})

// ------------------------------------------------------------- security

describe('schema money: functions only the owner can run', () => {
  const functions = [
    'money.allocate(bigint, money.allocation_part[], text)',
    'money.convert(bigint, numeric, numeric, text, text)',
    'money.round_half_even(numeric, numeric)',
    'money.check_range(numeric, text)',
    'money.minor_units(text)',
    'money.require_integer(numeric)',
    // #12 (20261215200013_fx_snapshots.sql).
    'money.cross_rate(numeric, numeric)',
    // #12's write helpers (20261216120000_fx_write_rpcs.sql).
    'money.fx_rate_status(timestamptz, timestamptz, timestamptz)',
    'money.parse_manual_rate(text)',
    'money.convert_exact(numeric, numeric, numeric, text, text)',
    'money.max_original(bigint, numeric, numeric, text, text)',
  ]

  it.each(['public', 'anon', 'authenticated', 'service_role'])(
    'grants %s nothing on the schema, the type or any function',
    async (role) => {
      // 'public' is a pseudo-role: has_*_privilege takes it as such.
      const { rows } = await pool.query(
        `select has_schema_privilege($1, 'money', 'usage') as usage,
                has_schema_privilege($1, 'money', 'create') as "create",
                has_type_privilege($1, 'money.allocation_part', 'usage') as type_usage,
                array(select has_function_privilege($1, f, 'execute')
                        from unnest($2::text[]) as f) as execute`,
        [role, functions],
      )
      expect(rows[0]).toEqual({
        usage: false,
        create: false,
        type_usage: false,
        execute: functions.map(() => false),
      })
    },
  )

  it('is owned by the role that ran the migrations', async () => {
    // Local: postgres. The test connects as the same role.
    const { rows } = await pool.query<{ owner: string; me: string }>(
      `select pg_get_userbyid(o.owner) as owner, current_user as me
         from (select nspowner as owner from pg_namespace where nspname = 'money'
               union all
               select typowner from pg_type
                where oid = 'money.allocation_part'::regtype
               union all
               select proowner from pg_proc
                where pronamespace = 'money'::regnamespace) o`,
    )
    expect(rows).toHaveLength(2 + functions.length)
    for (const row of rows) expect(row.owner).toBe(row.me)
  })

  it('makes every function immutable, security invoker, search_path pinned', async () => {
    const { rows } = await pool.query<{
      name: string
      volatile: string
      definer: boolean
      config: string[] | null
    }>(
      `select p.proname as name, p.provolatile as volatile,
              p.prosecdef as definer, p.proconfig as config
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'money'
        order by p.proname`,
    )
    expect(rows.map((r) => r.name)).toEqual([
      'allocate',
      'check_range',
      'convert',
      'convert_exact',
      'cross_rate',
      'fx_rate_status',
      'max_original',
      'minor_units',
      'parse_manual_rate',
      'require_integer',
      'round_half_even',
    ])
    for (const row of rows) {
      expect(row).toMatchObject({
        volatile: 'i',
        definer: false,
        config: ['search_path=""'],
      })
    }
  })
})
