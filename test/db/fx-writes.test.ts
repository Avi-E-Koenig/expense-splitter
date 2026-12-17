// Foreign currencies in the write RPCs (#12, docs/fx.md §3, §5–6):
// save_expense, update_expense and record_settlement at the cached market
// rate (fx_pair) or a typed manual rate, with the stale-at-save flag, as
// real users through the API. Plus the TS↔SQL differentials for the new
// SQL helpers: money.cross_rate ↔ lib/fx/cross.ts, money.fx_rate_status ↔
// lib/fx/policy.ts, money.parse_manual_rate ↔ lib/fx/manual.ts, and
// money.max_original against its own definition.
//
// Snapshots are written here as the table owner (pool), as the refresher
// does through its definers. Every test starts from an empty cache, and
// the file leaves it empty: the save and settle suites expect no rate.
import { randomUUID } from 'node:crypto'
import fc from 'fast-check'
import type { DatabaseError } from 'pg'
import { crossRate } from '@/lib/fx/cross'
import { validateManualRate } from '@/lib/fx/manual'
import { rateStatus } from '@/lib/fx/policy'
import {
  convertMinor,
  minorUnitFactor,
  parseRate,
  roundHalfEven,
} from '@/lib/money/convert'
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/lib/money/currencies'
import { MoneyInputError } from '@/lib/money/errors'
import { permanentUser, type ApiResult, type User } from './api'
import { addMember, expectError, newGroup, rpc } from './groups'
import {
  nets,
  otherCategory,
  pgError,
  userTransaction,
  waitsOnAdvisoryLock,
} from './ledger'
import { pool } from './pool'
import {
  arrayOf,
  body,
  bool,
  both,
  literal,
  nullable,
  obj,
  recordOf,
  str,
  unknownValue,
  type Check,
  type Infer,
} from '../body'

const NUM_RUNS = 300
const HOUR = 3600_000
const MAX_TX = 999_999_999_999_999n
const today = () => new Date().toISOString().slice(0, 10)

const isFxFields = obj({
  fx_rate: str,
  fx_source: literal('market', 'manual', 'seed'),
  fx_provider_ts: nullable(str),
  fx_stale_at_save: bool,
})
type FxFields = Infer<typeof isFxFields>
const isSaved = both(
  isFxFields,
  obj({
    expense_id: str,
    replayed: bool,
    currency: str,
    amount_minor: str,
    group_amount_minor: str,
    shares: arrayOf(obj({ member_id: str, share_minor: str, owed_minor: str })),
  }),
)
type Saved = Infer<typeof isSaved>
const isSettled = both(
  isFxFields,
  obj({
    settlement_id: str,
    replayed: bool,
    amount_minor: str,
    group_amount_minor: str,
    remaining_minor: str,
  }),
)
type Settled = Infer<typeof isSettled>

// ------------------------------------------------------------ the cache

async function clearCache() {
  await pool.query('delete from public.fx_snapshot_rates')
  await pool.query('delete from public.fx_snapshot_quarantine')
  await pool.query('delete from public.fx_snapshots')
}

/** A snapshot dated `ageMs` ago, next update 24 h after it (or `nextMs`). */
async function snapshot(
  ageMs: number,
  rates: Record<string, string>,
  nextMs?: number,
): Promise<{ id: string; updated: string }> {
  const updated = new Date(Date.now() - ageMs).toISOString()
  const next = new Date(nextMs ?? Date.parse(updated) + 24 * HOUR).toISOString()
  const client = await pool.connect()
  try {
    await client.query('begin')
    const { rows } = await client.query<{ id: string }>(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values ($1, $2) returning id::text`,
      [updated, next],
    )
    const id = rows[0]!.id
    for (const [quote, rate] of Object.entries(rates)) {
      await client.query(
        `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
         values ($1, $2, $3::numeric)`,
        [id, quote, rate],
      )
    }
    await client.query('commit')
    return { id, updated }
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    client.release()
  }
}

/** Every cache row, as text: equal digests = a byte-identical cache. */
async function cacheDigest(): Promise<string> {
  const { rows } = await pool.query<{ d: string }>(
    `select md5(coalesce(string_agg(x, '|' order by x), '')) as d from (
       select s::text as x from public.fx_snapshots s
       union all select r::text from public.fx_snapshot_rates r
       union all select q::text from public.fx_snapshot_quarantine q) t`,
  )
  return rows[0]!.d
}

const sameInstant = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b)

// ------------------------------------------------------------- fixtures

type Group = { id: string; currency: string; me: string; b: string }

let owner: User
let category: string

let groupsOfOwner = 0

/**
 * A new group with two members: the owner (`me`) and B. A user may own
 * 20 groups, so the owner is replaced every 15; each test uses one group,
 * with `owner` as the caller.
 */
async function group(currency: string): Promise<Group> {
  if (groupsOfOwner++ % 15 === 0) owner = await permanentUser()
  const g = await newGroup(owner, { p_currency: currency })
  const b = await addMember(owner, g.group_id, 'B')
  return { id: g.group_id, currency, me: g.member_id, b }
}

function expenseArgs(g: Group, over: Record<string, unknown> = {}) {
  return {
    p_group_id: g.id,
    p_request_id: randomUUID(),
    p_amount_minor: '1000',
    p_currency: g.currency,
    p_payer_member_id: g.me,
    p_participant_ids: [g.me, g.b],
    p_occurred_on: today(),
    p_category_id: category,
    p_description: 'Dinner',
    p_notes: null,
    ...over,
  }
}

const save = (args: Record<string, unknown>) => rpc(owner, 'save_expense', args)

function settleArgs(g: Group, over: Record<string, unknown> = {}) {
  return {
    p_group_id: g.id,
    p_request_id: randomUUID(),
    p_from_member: g.b,
    p_to_member: g.me,
    p_amount_minor: '100',
    p_currency: g.currency,
    p_occurred_on: today(),
    p_note: null,
    ...over,
  }
}

const settle = (args: Record<string, unknown>) =>
  rpc(owner, 'record_settlement', args)

/** A 200's body, checked against `shape` (or unread, without one). */
function ok(res: ApiResult): unknown
function ok<T>(res: ApiResult, shape: Check<T>): T
function ok(res: ApiResult, shape: Check<unknown> = unknownValue) {
  return body('ok', res, shape)
}

/** B owes `owed` (group minor units): `me` paid 2 × owed, split equally. */
async function debt(g: Group, owed: bigint) {
  ok(await save(expenseArgs(g, { p_amount_minor: String(owed * 2n) })))
}

type Row = FxFields & {
  fx_quote_ccy: string
  group_amount_minor: string
  version: number
}

async function expenseRow(id: string): Promise<Row> {
  const { rows } = await pool.query<Row>(
    `select fx_rate::text, fx_source, fx_provider_ts::text, fx_stale_at_save,
            fx_quote_ccy, group_amount_minor::text, version
       from public.expenses where id = $1`,
    [id],
  )
  return rows[0]!
}

async function settlementRow(id: string): Promise<Row> {
  const { rows } = await pool.query<Row>(
    `select fx_rate::text, fx_source, fx_provider_ts::text, fx_stale_at_save,
            fx_quote_ccy, group_amount_minor::text, 1 as version
       from public.settlements where id = $1`,
    [id],
  )
  return rows[0]!
}

beforeAll(async () => {
  category = await otherCategory()
})
beforeEach(clearCache)
afterAll(clearCache)

// ====================================================== differentials

type Outcome<T> = { ok: T } | { error: string }

async function sqlOutcome<T>(fn: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: await fn() }
  } catch (error) {
    const { code, message, detail } = error as DatabaseError
    if (message === 'MANUAL_RATE_INVALID' && detail) return { error: detail }
    if ((code === '22023' || code === '22004') && /^[A-Z_]+$/.test(message)) {
      return { error: message }
    }
    if (code) return { error: `SQLSTATE ${code}: ${message}` }
    throw error
  }
}

function tsOutcome<T>(fn: () => T): Outcome<T> {
  try {
    return { ok: fn() }
  } catch (error) {
    if (error instanceof MoneyInputError) return { error: error.code }
    throw error
  }
}

const SCALE = 10n ** 12n

/** coefficient / 10^scale as decimal text, trailing zeros kept. */
function decimal(coefficient: bigint, scale: number): string {
  const neg = coefficient < 0n
  const digits = (neg ? -coefficient : coefficient)
    .toString()
    .padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  const frac = scale > 0 ? `.${digits.slice(-scale)}` : ''
  return `${neg ? '-' : ''}${whole}${frac}`
}

describe('TS ↔ SQL differentials', () => {
  async function sqlCross(a: string, b: string) {
    return sqlOutcome(async () => {
      const { rows } = await pool.query<{ r: string | null }>(
        'select money.cross_rate($1::numeric, $2::numeric)::text as r',
        [a, b],
      )
      return rows[0]!.r
    })
  }

  it('money.cross_rate = lib/fx/cross.ts over the stored domain', async () => {
    // Legs as integers over 10^12 in [1, 10^21]: the whole stored domain,
    // with the boundaries weighted in.
    const leg = fc.oneof(
      fc.bigInt({ min: 1n, max: 10n ** 21n }),
      fc.bigInt({ min: 1n, max: 10n ** 6n }),
      fc.constantFrom(1n, SCALE, 10n ** 21n, 10n ** 21n - 1n, 2n, 5n),
    )
    await fc.assert(
      fc.asyncProperty(leg, leg, async (a, b) => {
        const from = decimal(a, 12)
        const to = decimal(b, 12)
        expect(await sqlCross(from, to)).toEqual(
          tsOutcome(() => crossRate(from, to)),
        )
      }),
      { numRuns: NUM_RUNS },
    )
  })

  it('money.cross_rate = lib/fx/cross.ts on rejected legs', async () => {
    const leg = fc
      .tuple(
        fc.oneof(
          fc.bigInt({ min: -(10n ** 23n), max: 2n * 10n ** 23n }),
          fc.constantFrom(0n, -1n, 1n, 10n ** 21n + 1n),
        ),
        fc.integer({ min: 0, max: 14 }),
      )
      .map(([c, s]) => decimal(c, s))
    await fc.assert(
      fc.asyncProperty(leg, leg, async (from, to) => {
        expect(await sqlCross(from, to)).toEqual(
          tsOutcome(() => crossRate(from, to)),
        )
      }),
      { numRuns: NUM_RUNS },
    )
  })

  it('half-even ties at the 12th decimal, both ways', async () => {
    for (const [from, to, want] of [
      ['8', '0.00000000002', '0.000000000002'], // 2.5e-12 → 2e-12
      ['8', '0.000000000012', '0.000000000002'], // 1.5e-12 → 2e-12
      ['8', '0.000000000028', '0.000000000004'], // 3.5e-12 → 4e-12
    ] as const) {
      expect(await sqlCross(from, to)).toEqual({ ok: want })
      expect(crossRate(from, to)).toBe(want)
    }
  })

  it('money.fx_rate_status = lib/fx/policy.ts rateStatus', async () => {
    const base = Date.parse('2026-12-16T00:00:00Z')
    // Offsets that land on and around every boundary: 3 h grace, 25 h
    // cap, 5 min skew, ±1 ms.
    const near = fc
      .tuple(
        fc.constantFrom(
          0,
          5 * 60_000,
          3 * HOUR,
          24 * HOUR,
          25 * HOUR,
          28 * HOUR,
        ),
        fc.constantFrom(-1, 0, 1),
        fc.constantFrom(-1, 1),
      )
      .map(([b, d, s]) => s * b + d)
    const offset = fc.oneof(
      near,
      fc.integer({ min: -60 * 24 * HOUR, max: 60 * 24 * HOUR }),
    )
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.tuple(offset, offset), { nil: null }),
        offset,
        async (snap, nowOffset) => {
          const now = new Date(base + nowOffset)
          const updated = snap && new Date(base + snap[0])
          const next = snap && new Date(base + snap[0] + snap[1])
          const want = rateStatus(
            snap ? { providerUpdatedAt: updated!, nextUpdateAt: next! } : null,
            now,
          )
          const { rows } = await pool.query<{ s: string }>(
            'select money.fx_rate_status($1, $2, $3) as s',
            [
              updated?.toISOString() ?? null,
              next?.toISOString() ?? null,
              now.toISOString(),
            ],
          )
          expect(rows[0]!.s).toBe(want)
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })

  it('fx_rate_status: missing, half-missing and non-finite inputs', async () => {
    const q = (a: string | null, b: string | null, c: string | null) =>
      sqlOutcome(async () => {
        const { rows } = await pool.query<{ s: string }>(
          'select money.fx_rate_status($1, $2, $3) as s',
          [a, b, c],
        )
        return rows[0]!.s
      })
    const t = '2026-12-16T00:00:00Z'
    expect(await q(null, null, t)).toEqual({ ok: 'missing' })
    expect(await q(t, null, t)).toEqual({ error: 'NULL_INPUT' })
    expect(await q(t, t, null)).toEqual({ error: 'NULL_INPUT' })
    expect(await q('infinity', t, t)).toEqual({ error: 'INVALID_TIME' })
    expect(await q(t, t, '-infinity')).toEqual({ error: 'INVALID_TIME' })
  })

  async function sqlManual(input: string) {
    return sqlOutcome(async () => {
      const { rows } = await pool.query<{ r: string }>(
        'select money.parse_manual_rate($1)::text as r',
        [input],
      )
      return rows[0]!.r
    })
  }
  const tsManual = (input: string) =>
    tsOutcome(() => validateManualRate(input).text)

  it('money.parse_manual_rate = lib/fx/manual.ts: same refusals, same canonical text', async () => {
    const chars = fc.constantFrom(
      ...'0123456789.-+e '.split(''),
      '😀', // two UTF-16 units, one character
      '0',
      '0',
      '1',
      '.',
    )
    const typed = fc.oneof(
      fc.string({ unit: chars, maxLength: 30 }),
      // Plausible rates: digits, a point, digits (leading/trailing zeros).
      fc
        .tuple(
          fc.string({
            unit: fc.constantFrom(...'0123456789'),
            minLength: 1,
            maxLength: 11,
          }),
          fc.option(
            fc.string({
              unit: fc.constantFrom(...'0123456789'),
              minLength: 1,
              maxLength: 14,
            }),
          ),
        )
        .map(([w, f]) => (f === null ? w : `${w}.${f}`)),
    )
    await fc.assert(
      fc.asyncProperty(typed, async (input) => {
        expect(await sqlManual(input)).toEqual(tsManual(input))
      }),
      { numRuns: NUM_RUNS * 2 },
    )
  })

  it.each([
    ['0.5', '0.5'],
    ['0.50', '0.5'],
    ['007.250', '7.25'],
    ['999999999.999999999999', '999999999.999999999999'],
    ['0.000000000001', '0.000000000001'],
  ])('manual rate %s is accepted as %s on both sides', async (input, want) => {
    expect(await sqlManual(input)).toEqual({ ok: want })
    expect(tsManual(input)).toEqual({ ok: want })
  })

  it.each([
    ['.5', 'INVALID_DECIMAL'],
    ['5.', 'INVALID_DECIMAL'],
    ['+1', 'INVALID_DECIMAL'],
    ['1e3', 'INVALID_DECIMAL'],
    [' 1', 'INVALID_DECIMAL'],
    ['１', 'INVALID_DECIMAL'], // fullwidth digit: \d and [0-9] are ASCII
    ['', 'INVALID_DECIMAL'],
    ['1.0000000000001', 'TOO_MANY_DECIMALS'],
    ['-1', 'NEGATIVE_NOT_ALLOWED'],
    ['-0', 'RATE_NOT_POSITIVE'],
    ['0', 'RATE_NOT_POSITIVE'],
    ['0.000', 'RATE_NOT_POSITIVE'],
    ['1000000000', 'TOO_LONG'], // 1e9 is a stored rate, never a typed one
    ['0000000001', 'TOO_LONG'],
    ['1'.repeat(25), 'TOO_LONG'],
    // Length is counted in characters (code points) on both sides: 13
    // emoji are 26 UTF-16 units (GPT review of #137); 21 pass parseDecimal's
    // 40-character guard too.
    ['😀'.repeat(13), 'INVALID_DECIMAL'],
    ['😀'.repeat(21), 'INVALID_DECIMAL'],
    ['😀'.repeat(25), 'TOO_LONG'],
    ['1'.repeat(12) + '😀'.repeat(12), 'INVALID_DECIMAL'],
    ['1'.repeat(12) + '😀'.repeat(13), 'TOO_LONG'],
  ])('manual rate %j is refused on both sides: %s', async (input, code) => {
    expect(await sqlManual(input)).toEqual({ error: code })
    expect(tsManual(input)).toEqual({ error: code })
  })

  const currency = fc.constantFrom(...SUPPORTED_CURRENCIES)
  const rateNum = fc.oneof(
    fc.bigInt({ min: 1n, max: 10n ** 21n }),
    fc.bigInt({ min: 1n, max: 10n ** 13n }),
  )

  it('money.convert_exact = money.convert wherever convert answers', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.bigInt({ min: 0n, max: MAX_TX }),
        rateNum,
        currency,
        currency,
        async (amount, num, from, to) => {
          const { rows } = await pool.query<{ exact: string }>(
            'select money.convert_exact($1::numeric, $2::numeric, $3, $4, $5)::text as exact',
            [amount.toString(), num.toString(), SCALE.toString(), from, to],
          )
          const tsExact = (() => {
            const f = minorUnitFactor({ num, den: SCALE }, from, to)
            return roundHalfEven(amount * f.num, f.den)
          })()
          expect(BigInt(rows[0]!.exact)).toBe(tsExact)
          const viaConvert = await sqlOutcome(async () => {
            const r = await pool.query<{ c: string }>(
              'select money.convert($1::bigint, $2::numeric, $3, $4, $5)::text as c',
              [amount.toString(), num.toString(), SCALE.toString(), from, to],
            )
            return r.rows[0]!.c
          })
          if ('ok' in viaConvert) expect(viaConvert.ok).toBe(rows[0]!.exact)
          else expect(viaConvert.error).toBe('AMOUNT_OUT_OF_RANGE')
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })

  it('money.max_original is the largest payment that fits (its definition)', async () => {
    const cap = fc.oneof(
      fc.bigInt({ min: 0n, max: MAX_TX }),
      fc.bigInt({ min: 0n, max: 1000n }),
      fc.constantFrom(0n, 1n, 2n, MAX_TX),
    )
    await fc.assert(
      fc.asyncProperty(
        cap,
        rateNum,
        currency,
        currency,
        async (c, num, from, to) => {
          const { rows } = await pool.query<{ x: string }>(
            'select money.max_original($1::bigint, $2::numeric, $3, $4, $5)::text as x',
            [c.toString(), num.toString(), SCALE.toString(), from, to],
          )
          const x = BigInt(rows[0]!.x)
          const f = minorUnitFactor({ num, den: SCALE }, from, to)
          const conv = (v: bigint) => roundHalfEven(v * f.num, f.den)
          expect(x >= 0n && x <= MAX_TX).toBe(true)
          if (x > 0n) expect(conv(x) <= c).toBe(true)
          if (x < MAX_TX) expect(conv(x + 1n) > c).toBe(true)
        },
      ),
      { numRuns: NUM_RUNS },
    )
  })

  it("max_original: fx.md §6's tie example (rate 0.01, cap 2 → 250, not 200)", async () => {
    const { rows } = await pool.query<{ x: string }>(
      `select money.max_original(2, 10000000000, 1000000000000, 'EUR', 'USD')::text as x`,
    )
    expect(rows[0]!.x).toBe('250')
  })
})

// ============================================================ the RPCs

describe('save_expense with a foreign currency', () => {
  it('a fresh market pair: the rate, its provider time, not stale', async () => {
    const g = await group('USD')
    const snap = await snapshot(HOUR, { EUR: '0.8' })
    const r = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    // 1 EUR = 1 / 0.8 = 1.25 USD; 10.00 EUR = 12.50 USD.
    expect(r).toMatchObject({
      currency: 'EUR',
      amount_minor: '1000',
      group_amount_minor: '1250',
      fx_rate: '1.25',
      fx_source: 'market',
      fx_stale_at_save: false,
    })
    expect(sameInstant(r.fx_provider_ts, snap.updated)).toBe(true)
    // Original shares and converted owed, each by the same weights.
    expect(r.shares.map((s) => [s.share_minor, s.owed_minor])).toEqual([
      ['500', '625'],
      ['500', '625'],
    ])
    const row = await expenseRow(r.expense_id)
    expect(row).toMatchObject({
      fx_rate: '1.25',
      fx_source: 'market',
      fx_stale_at_save: false,
      fx_quote_ccy: 'USD',
      group_amount_minor: '1250',
    })
    expect(sameInstant(row.fx_provider_ts, snap.updated)).toBe(true)
  })

  it('a stale pair is still used, and flagged stale at save', async () => {
    const g = await group('USD')
    await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    const r = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    expect(r).toMatchObject({ fx_rate: '1.25', fx_stale_at_save: true })
    expect((await expenseRow(r.expense_id)).fx_stale_at_save).toBe(true)
  })

  it('a later snapshot at another rate leaves stored rates and balances alone (spec 97)', async () => {
    const g = await group('USD')
    await snapshot(2 * HOUR, { EUR: '0.8' })
    const r = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    const before = await nets(g.id)
    // The daily refresh lands a newer snapshot: 1 EUR = 2 USD now.
    await snapshot(0, { EUR: '0.5' })
    expect(await nets(g.id)).toEqual(before)
    expect(await expenseRow(r.expense_id)).toMatchObject({
      fx_rate: '1.25',
      group_amount_minor: '1250',
    })
    // New writes do use it.
    const next = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    expect(next).toMatchObject({ fx_rate: '2', group_amount_minor: '2000' })
  })

  it('the stored flag is not recomputed when the pair later goes stale', async () => {
    const g = await group('USD')
    const snap = await snapshot(HOUR, { EUR: '0.8' })
    const r = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    await pool.query(
      `update public.fx_snapshots set provider_updated_at = provider_updated_at - interval '10 days',
              next_update_at = next_update_at - interval '10 days' where id = $1`,
      [snap.id],
    )
    expect((await expenseRow(r.expense_id)).fx_stale_at_save).toBe(false)
  })

  it('no pair at all: FX_RATE_REQUIRED, nothing written', async () => {
    const g = await group('USD')
    await snapshot(HOUR, { GBP: '0.7' })
    const res = await save(expenseArgs(g, { p_currency: 'EUR' }))
    expectError(res, '22023', 'FX_RATE_REQUIRED')
  })

  it('mixed snapshots: the newest holding BOTH legs, with ITS (older) time', async () => {
    const g = await group('GBP')
    const old = await snapshot(3 * 24 * HOUR, { EUR: '0.8', GBP: '0.5' })
    await snapshot(HOUR, { EUR: '0.9' }) // newest, but no GBP leg
    const r = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    // 1 EUR = 0.5 / 0.8 = 0.625 GBP, from the old snapshot only.
    expect(r).toMatchObject({ fx_rate: '0.625', fx_stale_at_save: true })
    expect(sameInstant(r.fx_provider_ts, old.updated)).toBe(true)
  })

  it('a refresh between preview and write: the write uses the new rate', async () => {
    const g = await group('USD')
    await snapshot(2 * HOUR, { EUR: '0.8' })
    const preview = ok(
      await rpc(owner, 'fx_pair', { p_from: 'EUR', p_to: 'USD' }),
      obj({ rate: str }),
    )
    expect(preview.rate).toBe('1.25')
    await snapshot(HOUR, { EUR: '0.5' })
    const r = ok(await save(expenseArgs(g, { p_currency: 'EUR' })), isSaved)
    // The answer, not the preview, is authoritative (the UI compares).
    expect(r).toMatchObject({ fx_rate: '2', group_amount_minor: '2000' })
  })

  it('a replay returns the stored result whatever the cache holds now', async () => {
    const g = await group('USD')
    await snapshot(HOUR, { EUR: '0.8' })
    const args = expenseArgs(g, { p_currency: 'EUR' })
    const first = ok(await save(args), isSaved)
    await clearCache()
    const again = ok(await save(args), isSaved)
    expect(again).toEqual({ ...first, replayed: true })
  })

  it('a manual rate: source manual, no provider time, never stale; the cache is untouched', async () => {
    const g = await group('USD')
    await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    const before = await cacheDigest()
    const r = ok(
      await save(expenseArgs(g, { p_currency: 'EUR', p_manual_rate: '1.10' })),
      isSaved,
    )
    expect(r).toMatchObject({
      fx_rate: '1.1',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
      group_amount_minor: '1100',
    })
    expect(await cacheDigest()).toBe(before)
  })

  it('a manual rate needs no cache at all', async () => {
    const g = await group('USD')
    const r = ok(
      await save(
        expenseArgs(g, {
          p_currency: 'JPY',
          p_amount_minor: '1500',
          p_manual_rate: '0.0067',
        }),
      ),
      isSaved,
    )
    // 1500 JPY × 0.0067 = 10.05 USD.
    expect(r).toMatchObject({ fx_rate: '0.0067', group_amount_minor: '1005' })
  })

  it('FX_RATE_NOT_ALLOWED: a manual rate on the group currency', async () => {
    const g = await group('USD')
    expectError(
      await save(expenseArgs(g, { p_manual_rate: '1' })),
      '22023',
      'FX_RATE_NOT_ALLOWED',
    )
  })

  it.each([
    ['.5', 'INVALID_DECIMAL'],
    ['1e3', 'INVALID_DECIMAL'],
    ['0', 'RATE_NOT_POSITIVE'],
    ['1000000000', 'TOO_LONG'],
    ['1.0000000000001', 'TOO_MANY_DECIMALS'],
  ])(
    'MANUAL_RATE_INVALID for %j (detail %s), before the lock',
    async (rate, detail) => {
      const g = await group('USD')
      const res = await save(
        expenseArgs(g, { p_currency: 'EUR', p_manual_rate: rate }),
      )
      expectError(res, '22023', 'MANUAL_RATE_INVALID')
      expect((res.body as { details: string }).details).toBe(detail)
    },
  )

  it('the group currency: rate 1, market, no provider time, whatever the cache', async () => {
    const g = await group('USD')
    await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    const r = ok(await save(expenseArgs(g)), isSaved)
    expect(r).toMatchObject({
      fx_rate: '1',
      fx_source: 'market',
      fx_provider_ts: null,
      fx_stale_at_save: false,
    })
  })

  describe('rounding boundaries (half-even, both scale directions)', () => {
    it.each([
      // [group, currency, amount, manual rate]
      ['JPY', 'KWD', '1', '500'], // 0.5 JPY → 0: refused below
      ['JPY', 'KWD', '3', '500'], // 1.5 → 2
      ['JPY', 'KWD', '5', '500'], // 2.5 → 2
      ['KWD', 'JPY', '1234567', '0.002'], // 2469.134 KWD
      ['KRW', 'BHD', '999999999999', '3500'], // 3.5e15 KRW: out of range
      ['BHD', 'KRW', '999999999999999', '0.000000000001'], // tiny → 1 fils
      ['USD', 'JPY', '999999999999999', '0.000000000001'],
      ['JPY', 'USD', '1', '999999999.999999999999'],
    ])(
      '%s group, %s %s at %s matches lib/money convertMinor',
      async (gc, cur, amount, rate) => {
        const g = await group(gc)
        const res = await save(
          expenseArgs(g, {
            p_currency: cur,
            p_amount_minor: amount,
            p_manual_rate: rate,
          }),
        )
        const want = tsOutcome(() =>
          convertMinor(
            BigInt(amount),
            parseRate(rate),
            cur as CurrencyCode,
            gc as CurrencyCode,
          ),
        )
        if ('error' in want) {
          expectError(res, '22023', want.error)
        } else if (want.ok === 0n) {
          expectError(res, '22023', 'AMOUNT_CONVERTS_TO_ZERO')
        } else {
          expect(ok(res, isSaved).group_amount_minor).toBe(want.ok.toString())
        }
      },
    )
  })

  it('AMOUNT_CONVERTS_TO_ZERO at a market rate too, and nothing is written', async () => {
    const g = await group('JPY')
    // 1 KWD = 150 / 0.3 = 500 JPY.
    await snapshot(HOUR, { KWD: '0.3', JPY: '150' })
    const res = await save(
      expenseArgs(g, { p_currency: 'KWD', p_amount_minor: '1' }),
    )
    // 0.001 KWD × 500 = 0.5 JPY → 0 (half-even).
    expectError(res, '22023', 'AMOUNT_CONVERTS_TO_ZERO')
    const { rows } = await pool.query(
      'select 1 from public.expenses where group_id = $1',
      [g.id],
    )
    expect(rows).toHaveLength(0)
  })

  describe('the request hash', () => {
    it('0.50 and 0.5 are the same request: it replays', async () => {
      const g = await group('USD')
      const args = expenseArgs(g, { p_currency: 'EUR', p_manual_rate: '0.50' })
      const first = ok(await save(args), isSaved)
      const again = ok(await save({ ...args, p_manual_rate: '0.5' }), isSaved)
      expect(again).toEqual({ ...first, replayed: true })
    })

    it('with and without a manual rate are different requests', async () => {
      const g = await group('USD')
      await snapshot(HOUR, { EUR: '0.8' })
      const args = expenseArgs(g, { p_currency: 'EUR' })
      ok(await save(args))
      expectError(
        await save({ ...args, p_manual_rate: '1.25' }),
        '23505',
        'IDEMPOTENCY_CONFLICT',
      )
    })

    it("without a manual rate the hash is #10's, so a legacy receipt replays", async () => {
      const g = await group('USD')
      const args = expenseArgs(g)
      const first = ok(await save(args), isSaved)
      // The hash #10 computed, byte for byte.
      const { rows } = await pool.query<{ want: string; got: string }>(
        `select encode(sha256(convert_to(jsonb_build_object(
                  'op', 'save_expense', 'v', 1, 'actor', $1::uuid,
                  'group', $2::uuid, 'amount', '1000', 'currency', 'USD',
                  'payer', $3::uuid,
                  'participants', to_jsonb((select array_agg(x order by x)
                                              from unnest($4::uuid[]) x)),
                  'occurred_on', $5::text, 'category', $6::uuid,
                  'description', 'Dinner', 'notes', null)::text, 'UTF8')), 'hex') as want,
                (select request_hash from public.ledger_receipts
                  where group_id = $2 and request_id = $7) as got`,
        [
          owner.id,
          g.id,
          g.me,
          [g.me, g.b],
          today(),
          category,
          args.p_request_id,
        ],
      )
      expect(rows[0]!.got).toBe(rows[0]!.want)
      // A receipt stored before this migration has no fx fields: it
      // replays as stored.
      await pool.query(
        `update public.ledger_receipts
            set result = result - 'fx_rate' - 'fx_source' - 'fx_provider_ts' - 'fx_stale_at_save'
          where group_id = $1 and request_id = $2`,
        [g.id, args.p_request_id],
      )
      const legacy = ok(await save(args), recordOf(unknownValue))
      expect(legacy.replayed).toBe(true)
      expect(legacy.expense_id).toBe(first.expense_id)
      expect(legacy).not.toHaveProperty('fx_rate')
    })
  })

  it.each([
    ['a source', { p_fx_source: 'manual' }],
    ['a stale flag', { p_fx_stale_at_save: false }],
    ['a provider time', { p_fx_provider_ts: '2026-01-01T00:00:00Z' }],
    ['a converted amount', { p_group_amount_minor: '1' }],
  ])(
    'rejects %s from the client (no such parameter)',
    async (_label, extra) => {
      const g = await group('USD')
      const res = await save({
        ...expenseArgs(g, { p_currency: 'EUR', p_manual_rate: '1' }),
        ...extra,
      })
      expect(res.status).toBe(404)
      expect(pgError(res).code).toBe('PGRST202')
      const { rows } = await pool.query(
        'select 1 from public.expenses where group_id = $1',
        [g.id],
      )
      expect(rows).toHaveLength(0)
    },
  )

  it('race: the rate is resolved after the group lock (a refresh while waiting is used)', async () => {
    const g = await group('USD')
    await snapshot(2 * HOUR, { EUR: '0.8' })
    const first = await userTransaction(owner)
    const second = await userTransaction(owner)
    try {
      await first.query(
        `select public.save_expense($1, gen_random_uuid(), '100', 'USD', $2,
                array[$2]::uuid[], current_date, $3, 'holder')`,
        [g.id, g.me, category],
      )
      const pending = second.query<{ r: Saved }>(
        `select public.save_expense($1, gen_random_uuid(), '1000', 'EUR', $2,
                array[$2]::uuid[], current_date, $3, 'waiter') as r`,
        [g.id, g.me, category],
      )
      expect(await waitsOnAdvisoryLock(second.pid)).toBe(true)
      await snapshot(HOUR, { EUR: '0.5' })
      await first.done('commit')
      const r = (await pending).rows[0]!.r
      expect(r.fx_rate).toBe('2')
      await second.done('commit')
    } catch (e) {
      await Promise.allSettled([
        first.done('rollback'),
        second.done('rollback'),
      ])
      throw e
    }
  })
})

describe('update_expense and the stored rate', () => {
  async function newForeign(g: Group, manual?: string) {
    return ok(
      await save(
        expenseArgs(g, {
          p_currency: 'EUR',
          ...(manual ? { p_manual_rate: manual } : {}),
        }),
      ),
      isSaved,
    )
  }

  function update(
    g: Group,
    id: string,
    version: number,
    over: Record<string, unknown> = {},
  ) {
    return rpc(owner, 'update_expense', {
      ...expenseArgs(g, { p_currency: 'EUR', p_amount_minor: '2000' }),
      p_expense_id: id,
      p_expected_version: version,
      p_split_type: 'equal',
      ...over,
    })
  }

  it('foreign and unchanged: rate, source, provider time and stale flag kept, whatever the cache', async () => {
    const g = await group('USD')
    const snap = await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    const saved = await newForeign(g)
    expect(saved.fx_stale_at_save).toBe(true)
    await clearCache()
    await snapshot(HOUR, { EUR: '0.5' })
    const r = ok(await update(g, saved.expense_id, 1), isSaved)
    expect(r).toMatchObject({
      fx_rate: '1.25',
      fx_source: 'market',
      fx_stale_at_save: true,
      group_amount_minor: '2500',
    })
    expect(sameInstant(r.fx_provider_ts, snap.updated)).toBe(true)
    const row = await expenseRow(saved.expense_id)
    expect(row).toMatchObject({
      fx_rate: '1.25',
      fx_stale_at_save: true,
      version: 2,
    })
  })

  it('foreign and unchanged with no cache at all: still the stored rate', async () => {
    const g = await group('USD')
    const saved = await newForeign(g, '1.1')
    const r = ok(await update(g, saved.expense_id, 1), isSaved)
    expect(r).toMatchObject({
      fx_rate: '1.1',
      fx_source: 'manual',
      group_amount_minor: '2200',
    })
  })

  it('a new manual rate replaces the stored one: manual, not stale', async () => {
    const g = await group('USD')
    await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    const saved = await newForeign(g)
    const before = await cacheDigest()
    const r = ok(
      await update(g, saved.expense_id, 1, { p_manual_rate: '1.5' }),
      isSaved,
    )
    expect(r).toMatchObject({
      fx_rate: '1.5',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
      group_amount_minor: '3000',
    })
    expect(await cacheDigest()).toBe(before)
  })

  it('currency changed: resolved afresh, with a fresh stale flag', async () => {
    const g = await group('USD')
    await snapshot(3 * 24 * HOUR, { EUR: '0.8', GBP: '0.5' })
    const saved = await newForeign(g)
    await snapshot(HOUR, { EUR: '0.8', GBP: '0.4' })
    const r = ok(
      await update(g, saved.expense_id, 1, { p_currency: 'GBP' }),
      isSaved,
    )
    expect(r).toMatchObject({
      fx_rate: '2.5',
      fx_stale_at_save: false,
      group_amount_minor: '5000',
    })
  })

  it('currency changed to one with no pair: FX_RATE_REQUIRED, row unchanged', async () => {
    const g = await group('USD')
    const saved = await newForeign(g, '1.1')
    expectError(
      await update(g, saved.expense_id, 1, { p_currency: 'GBP' }),
      '22023',
      'FX_RATE_REQUIRED',
    )
    expect((await expenseRow(saved.expense_id)).version).toBe(1)
  })

  it('back to the group currency: rate 1; a manual rate there is FX_RATE_NOT_ALLOWED', async () => {
    const g = await group('USD')
    const saved = await newForeign(g, '1.1')
    expectError(
      await update(g, saved.expense_id, 1, {
        p_currency: 'USD',
        p_manual_rate: '1',
      }),
      '22023',
      'FX_RATE_NOT_ALLOWED',
    )
    const r = ok(
      await update(g, saved.expense_id, 1, { p_currency: 'USD' }),
      isSaved,
    )
    expect(r).toMatchObject({
      fx_rate: '1',
      fx_source: 'market',
      fx_stale_at_save: false,
    })
  })

  // The editor's currency change (#165, stories 86/88): the paths the
  // form takes that the cases above don't.

  it('group currency → foreign: the market pair, with its provider time and a fresh flag', async () => {
    const g = await group('USD')
    const snap = await snapshot(HOUR, { EUR: '0.8' })
    const saved = ok(await save(expenseArgs(g)), isSaved)
    const r = ok(await update(g, saved.expense_id, 1), isSaved)
    expect(r).toMatchObject({
      currency: 'EUR',
      fx_rate: '1.25',
      fx_source: 'market',
      fx_stale_at_save: false,
      group_amount_minor: '2500',
    })
    expect(sameInstant(r.fx_provider_ts, snap.updated)).toBe(true)
    expect(await expenseRow(saved.expense_id)).toMatchObject({
      fx_quote_ccy: 'USD',
      version: 2,
    })
  })

  it('group currency → foreign with a manual rate: manual, the cache untouched', async () => {
    const g = await group('USD')
    await snapshot(HOUR, { EUR: '0.8' })
    const saved = ok(await save(expenseArgs(g)), isSaved)
    const before = await cacheDigest()
    const r = ok(
      await update(g, saved.expense_id, 1, { p_manual_rate: '2' }),
      isSaved,
    )
    expect(r).toMatchObject({
      fx_rate: '2',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
      group_amount_minor: '4000',
    })
    expect(await cacheDigest()).toBe(before)
  })

  it('group currency → foreign with no pair and no manual rate: FX_RATE_REQUIRED, row unchanged', async () => {
    const g = await group('USD')
    const saved = ok(await save(expenseArgs(g)), isSaved)
    expectError(
      await update(g, saved.expense_id, 1),
      '22023',
      'FX_RATE_REQUIRED',
    )
    expect(await expenseRow(saved.expense_id)).toMatchObject({
      fx_rate: '1',
      group_amount_minor: '1000',
      version: 1,
    })
  })

  it('a stored manual rate is not carried to another currency: the new pair is the market one', async () => {
    const g = await group('USD')
    const snap = await snapshot(HOUR, { GBP: '0.5' })
    const saved = await newForeign(g, '1.1')
    const r = ok(
      await update(g, saved.expense_id, 1, { p_currency: 'GBP' }),
      isSaved,
    )
    expect(r).toMatchObject({
      fx_rate: '2',
      fx_source: 'market',
      group_amount_minor: '4000',
    })
    expect(sameInstant(r.fx_provider_ts, snap.updated)).toBe(true)
  })

  it('a stale version beats a missing rate: VERSION_CONFLICT with the current version, row unchanged', async () => {
    const g = await group('USD')
    const saved = await newForeign(g, '1.1')
    ok(
      await update(g, saved.expense_id, 1, { p_description: 'Renamed' }),
      isSaved,
    )
    // GBP has no pair: the version is checked before any rate is resolved.
    const res = await update(g, saved.expense_id, 1, { p_currency: 'GBP' })
    expectError(res, 'PT409', 'VERSION_CONFLICT')
    expect((res.body as { details?: string }).details).toBe('2')
    expect(await expenseRow(saved.expense_id)).toMatchObject({
      fx_rate: '1.1',
      version: 2,
    })
  })

  it('a currency change replays as stored after the cache moves; 0.50 and 0.5 are one request', async () => {
    const g = await group('USD')
    await snapshot(HOUR, { GBP: '0.5' })
    const saved = await newForeign(g, '1.1')
    const args = {
      p_request_id: randomUUID(),
      p_currency: 'GBP',
    }
    const first = ok(await update(g, saved.expense_id, 1, args), isSaved)
    await clearCache()
    await snapshot(0, { GBP: '0.25' })
    const again = ok(await update(g, saved.expense_id, 1, args), isSaved)
    expect(again).toEqual({ ...first, replayed: true })

    const manualId = randomUUID()
    const m1 = ok(
      await update(g, saved.expense_id, 2, {
        p_request_id: manualId,
        p_currency: 'GBP',
        p_manual_rate: '0.50',
      }),
      isSaved,
    )
    expect(m1).toMatchObject({ fx_rate: '0.5', fx_source: 'manual' })
    const m2 = ok(
      await update(g, saved.expense_id, 2, {
        p_request_id: manualId,
        p_currency: 'GBP',
        p_manual_rate: '0.5',
      }),
      isSaved,
    )
    expect(m2).toEqual({ ...m1, replayed: true })
  })

  it('an invalid manual rate on an edit: MANUAL_RATE_INVALID, row unchanged', async () => {
    const g = await group('USD')
    const saved = await newForeign(g, '1.1')
    expectError(
      await update(g, saved.expense_id, 1, { p_manual_rate: '.5' }),
      '22023',
      'MANUAL_RATE_INVALID',
    )
    expect((await expenseRow(saved.expense_id)).version).toBe(1)
  })

  // Rows saved before a currency rebase: test/db/currency-rebase.test.ts.

  it('AMOUNT_CONVERTS_TO_ZERO on an edit too', async () => {
    const g = await group('JPY')
    const saved = ok(
      await save(
        expenseArgs(g, {
          p_currency: 'KWD',
          p_amount_minor: '3',
          p_manual_rate: '500',
        }),
      ),
      isSaved,
    )
    expectError(
      await rpc(owner, 'update_expense', {
        ...expenseArgs(g, { p_currency: 'KWD', p_amount_minor: '1' }),
        p_expense_id: saved.expense_id,
        p_expected_version: 1,
        p_split_type: 'equal',
      }),
      '22023',
      'AMOUNT_CONVERTS_TO_ZERO',
    )
  })
})

describe('record_settlement in a foreign currency (fx.md §6)', () => {
  it('converts at the market pair and moves the nets by the group amount', async () => {
    const g = await group('USD')
    await debt(g, 10_000n)
    await snapshot(HOUR, { EUR: '0.8' })
    const r = ok(
      await settle(
        settleArgs(g, { p_currency: 'EUR', p_amount_minor: '4000' }),
      ),
      isSettled,
    )
    expect(r).toMatchObject({
      fx_rate: '1.25',
      fx_source: 'market',
      fx_stale_at_save: false,
      group_amount_minor: '5000',
      remaining_minor: '5000',
    })
    expect((await nets(g.id)).get(g.b)).toBe(-5000n)
    expect((await settlementRow(r.settlement_id)).fx_rate).toBe('1.25')
  })

  it('a stale pair is flagged; a manual rate is not, and leaves the cache untouched', async () => {
    const g = await group('USD')
    await debt(g, 10_000n)
    await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    const stale = ok(
      await settle(settleArgs(g, { p_currency: 'EUR' })),
      isSettled,
    )
    expect(stale.fx_stale_at_save).toBe(true)
    expect((await settlementRow(stale.settlement_id)).fx_stale_at_save).toBe(
      true,
    )
    const before = await cacheDigest()
    const manual = ok(
      await settle(settleArgs(g, { p_currency: 'EUR', p_manual_rate: '2' })),
      isSettled,
    )
    expect(manual).toMatchObject({
      fx_source: 'manual',
      fx_stale_at_save: false,
      group_amount_minor: '200',
    })
    expect(await cacheDigest()).toBe(before)
  })

  it("AMOUNT_EXCEEDS_BALANCE's detail is the max payment in the PAYMENT's currency (the tie case)", async () => {
    const g = await group('USD')
    await debt(g, 2n)
    const res = await settle(
      settleArgs(g, {
        p_currency: 'EUR',
        p_amount_minor: '251',
        p_manual_rate: '0.01',
      }),
    )
    expectError(res, '22023', 'AMOUNT_EXCEEDS_BALANCE')
    expect((res.body as { details: string }).details).toBe('250')
    // 250 converts to 2.5 → 2 (half-even): exactly the cap.
    const r = ok(
      await settle(
        settleArgs(g, {
          p_currency: 'EUR',
          p_amount_minor: '250',
          p_manual_rate: '0.01',
        }),
      ),
      isSettled,
    )
    expect(r).toMatchObject({ group_amount_minor: '2', remaining_minor: '0' })
  })

  it('a group-currency payment over the cap: the detail is the cap, as before', async () => {
    const g = await group('USD')
    await debt(g, 500n)
    const res = await settle(settleArgs(g, { p_amount_minor: '501' }))
    expectError(res, '22023', 'AMOUNT_EXCEEDS_BALANCE')
    expect((res.body as { details: string }).details).toBe('500')
  })

  it('NO_PAYMENT_FITS: every positive payment converts above the cap', async () => {
    const g = await group('USD')
    await debt(g, 1n)
    // 1 JPY = 0.03 USD: 1 JPY → 3 cents > the 1-cent cap.
    const res = await settle(
      settleArgs(g, {
        p_currency: 'JPY',
        p_amount_minor: '1',
        p_manual_rate: '0.03',
      }),
    )
    expectError(res, '22023', 'NO_PAYMENT_FITS')
  })

  it('AMOUNT_CONVERTS_TO_ZERO before the cap', async () => {
    const g = await group('JPY')
    await debt(g, 1000n)
    const res = await settle(
      settleArgs(g, {
        p_currency: 'KWD',
        p_amount_minor: '1',
        p_manual_rate: '500',
      }),
    )
    expectError(res, '22023', 'AMOUNT_CONVERTS_TO_ZERO')
  })

  it('debt above the transaction limit: the cap is the limit', async () => {
    const g = await group('USD')
    // Three maximum expenses, split equally: B owes 1.5 × 10^15 − 1.5.
    for (let i = 0; i < 3; i++) {
      ok(await save(expenseArgs(g, { p_amount_minor: MAX_TX.toString() })))
    }
    expect(-(await nets(g.id)).get(g.b)!).toBeGreaterThan(MAX_TX)
    // In another currency: 2 × x must fit 999,999,999,999,999.
    const over = await settle(
      settleArgs(g, {
        p_currency: 'EUR',
        p_amount_minor: '500000000000000',
        p_manual_rate: '2',
      }),
    )
    expectError(over, '22023', 'AMOUNT_EXCEEDS_BALANCE')
    expect((over.body as { details: string }).details).toBe('499999999999999')
    // Exactly the limit, in the group currency, is accepted.
    const r = ok(
      await settle(settleArgs(g, { p_amount_minor: MAX_TX.toString() })),
      isSettled,
    )
    expect(r.group_amount_minor).toBe(MAX_TX.toString())
  })

  it('the hash: 2.0 and 2 replay; a replay ignores the cache', async () => {
    const g = await group('USD')
    await debt(g, 10_000n)
    const args = settleArgs(g, { p_currency: 'EUR', p_manual_rate: '2.0' })
    const first = ok(await settle(args), isSettled)
    const again = ok(await settle({ ...args, p_manual_rate: '2' }), isSettled)
    expect(again).toEqual({ ...first, replayed: true })
    expectError(
      await settle({ ...args, p_manual_rate: undefined }),
      '23505',
      'IDEMPOTENCY_CONFLICT',
    )
  })

  it('a refresh between preview and write: the settlement uses the new rate', async () => {
    const g = await group('USD')
    await debt(g, 10_000n)
    await snapshot(2 * HOUR, { EUR: '0.8' })
    await snapshot(HOUR, { EUR: '0.5' })
    const r = ok(await settle(settleArgs(g, { p_currency: 'EUR' })), isSettled)
    expect(r).toMatchObject({ fx_rate: '2', group_amount_minor: '200' })
  })

  it('concurrent foreign settlements against one balance: the second waits, then is refused', async () => {
    const g = await group('USD')
    await debt(g, 1000n)
    await snapshot(HOUR, { EUR: '0.8' })
    const first = await userTransaction(owner)
    const second = await userTransaction(owner)
    const call = `select public.record_settlement($1, gen_random_uuid(), $2, $3, '800',
                    'EUR', current_date, null, null) as r`
    try {
      // 8.00 EUR = 10.00 USD: the whole balance.
      const r = (await first.query<{ r: Settled }>(call, [g.id, g.b, g.me]))
        .rows[0]!.r
      expect(r.remaining_minor).toBe('0')
      const pending = second.query(call, [g.id, g.b, g.me])
      expect(await waitsOnAdvisoryLock(second.pid)).toBe(true)
      await first.done('commit')
      await expect(pending).rejects.toThrow('PAYER_NOT_OWING')
      await second.done('rollback')
    } catch (e) {
      await Promise.allSettled([
        first.done('rollback'),
        second.done('rollback'),
      ])
      throw e
    }
    expect((await nets(g.id)).get(g.b)).toBe(0n)
  })
})

describe('the snapshot read', () => {
  it("carries each row's fx source, provider time and stale flag", async () => {
    const g = await group('USD')
    await debt(g, 10_000n)
    await snapshot(3 * 24 * HOUR, { EUR: '0.8' })
    ok(await save(expenseArgs(g, { p_currency: 'EUR' })))
    ok(await settle(settleArgs(g, { p_currency: 'EUR', p_manual_rate: '2' })))
    const snap = ok(
      await rpc(owner, 'get_group_snapshot', { p_group_id: g.id }),
      obj({
        expenses: arrayOf(recordOf(unknownValue)),
        settlements: arrayOf(recordOf(unknownValue)),
      }),
    )
    expect(
      snap.expenses
        .map((e) => [e.currency, e.fx_source, e.fx_stale_at_save])
        .sort(),
    ).toEqual([
      ['EUR', 'market', true],
      ['USD', 'market', false],
    ])
    expect(snap.settlements[0]).toMatchObject({
      fx_rate: '2',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
    })
  })
})
