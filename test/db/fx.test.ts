// The FX cache (#12, docs/fx.md §2–3): fx_snapshots / fx_snapshot_rates
// (whole provider answers, base USD), money.cross_rate (b / a, rounded
// once, half-even, 12 decimals) and fx_pair, the one read path, as real
// users through the API. Snapshots are written here as the table owner
// (pool), as the later refresher RPCs will: no API role can write them.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { roundHalfEven } from '@/lib/money/convert'
import { anonymousUser, permanentUser, rest, rows, type User } from './api'
import { expectError, rpc } from './groups'
import { userTransaction } from './ledger'
import { pool } from './pool'
import { body, nullable, obj, str } from '../body'

const isPair = obj({
  rate: str,
  snapshot_id: nullable(str),
  provider_updated_at: nullable(str),
  next_update_at: nullable(str),
})

const SCALE = 10n ** 12n

async function clearCache() {
  await pool.query('delete from public.fx_snapshot_rates')
  await pool.query('delete from public.fx_snapshot_quarantine')
  await pool.query('delete from public.fx_snapshots')
}

/** One snapshot: 1 USD = rates[quote] quote. Returns its id (text). */
async function snapshot(
  updated: string,
  rates: Record<string, string>,
  next = new Date(Date.parse(updated) + 24 * 3600_000).toISOString(),
): Promise<string> {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const { rows: r } = await client.query<{ id: string }>(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values ($1, $2) returning id::text`,
      [updated, next],
    )
    const id = r[0]!.id
    for (const [quote, rate] of Object.entries(rates)) {
      await client.query(
        `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
         values ($1, $2, $3::numeric)`,
        [id, quote, rate],
      )
    }
    await client.query('commit')
    return id
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    client.release()
  }
}

async function pair(who: User | null, from: unknown, to: unknown) {
  return rpc(who, 'fx_pair', { p_from: from, p_to: to })
}

async function pairOf(who: User, from: string, to: string) {
  return body('pairOf', await pair(who, from, to), nullable(isPair))
}

async function cross(from: string, to: string): Promise<string | null> {
  const { rows: r } = await pool.query<{ r: string | null }>(
    'select money.cross_rate($1::numeric, $2::numeric)::text as r',
    [from, to],
  )
  return r[0]!.r
}

/** The TS reference: integer coefficients over 10^12, rounded once. */
function crossReference(a: bigint, b: bigint): bigint | null {
  const r = roundHalfEven(b * SCALE, a)
  return r === 0n || r > 10n ** 9n * SCALE ? null : r
}

/** A coefficient over 10^12 as canonical decimal text ("1.5", "0.0067"). */
function decimal(coefficient: bigint): string {
  const whole = coefficient / SCALE
  const fraction = (coefficient % SCALE)
    .toString()
    .padStart(12, '0')
    .replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}

let user: User

beforeAll(async () => {
  user = await anonymousUser()
})
beforeEach(clearCache)
afterAll(clearCache)

describe('money.cross_rate', () => {
  it.each([
    // [from_usd, to_usd, A→B]
    ['1', '0.92', '0.92'], // from USD: the leg exactly
    ['0.9200', '1', '1.086956521739'], // to USD: the inverse, rounded
    ['0.92', '156.42', '170.021739130435'],
    ['3', '1', '0.333333333333'],
    ['0.5', '150', '300'],
    ['150', '0.5', '0.003333333333'],
    // Ties at the 12th decimal go to the even neighbour.
    ['8', '0.000000000012', '0.000000000002'], // 1.5e-12
    ['8', '0.00000000002', '0.000000000002'], // 2.5e-12 (round(): 3e-12)
    ['8', '0.000000000028', '0.000000000004'], // 3.5e-12
    // 0-decimal and 3-decimal quotes both ways (the scale is the rate's,
    // not the currency's).
    ['156.42', '0.3075', '0.001965861143'], // JPY → KWD
    ['0.3075', '156.42', '508.682926829268'], // KWD → JPY
    // The extremes of the legs' domain.
    ['1000000000', '1000000000', '1'],
    ['0.000000000001', '0.001', '1000000000'], // exactly 1e9: allowed
    ['1000000000', '1', '0.000000001'],
    // 21 significant digits survive (numeric ÷ would keep ~16).
    ['1', '999999999.123456789012', '999999999.123456789012'],
  ])('%s → %s = %s', async (a, b, want) => {
    expect(await cross(a, b)).toBe(want)
  })

  it.each([
    ['rounds to 0', '1000000000', '0.000000000001'],
    ['rounds to 0 at the tie', '2', '0.000000000001'], // 0.5e-12 → 0
    ['above 1e9', '0.000000000001', '1000000000'],
    ['just above 1e9', '0.000000000001', '0.001000000001'],
  ])('%s: NULL (no usable rate, never clamped)', async (_, a, b) => {
    expect(await cross(a, b)).toBeNull()
  })

  it.each([
    ['NaN', 'NaN', 'RATE_NOT_POSITIVE'],
    ['Infinity', 'Infinity', 'RATE_NOT_POSITIVE'],
    ['-Infinity', '-Infinity', 'RATE_NOT_POSITIVE'],
    ['zero', '0', 'RATE_NOT_POSITIVE'],
    ['negative', '-1', 'RATE_NOT_POSITIVE'],
    ['13 decimals', '0.0000000000001', 'TOO_MANY_DECIMALS'],
    ['above 1e9', '1000000000.5', 'TOO_LONG'],
  ])('a %s leg raises %s, either side', async (_, bad, code) => {
    await expect(cross(bad, '1')).rejects.toThrow(code)
    await expect(cross('1', bad)).rejects.toThrow(code)
  })

  it('a null leg raises NULL_INPUT', async () => {
    await expect(
      pool.query('select money.cross_rate(null, 1)'),
    ).rejects.toMatchObject({ code: '22004', message: 'NULL_INPUT' })
  })

  it('matches the exact integer reference on generated legs', async () => {
    // Legs from 1e-12 to 1e9, spread over every magnitude, plus ties.
    const legs: bigint[] = []
    let seed = 12345
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31)
    for (let i = 0; i < 300; i++) {
      const digits = 1 + (next() % 21) // 1 .. 21 digits: 1e-12 .. 1e9
      let c = 0n
      for (let d = 0; d < digits; d++) c = c * 10n + BigInt(next() % 10)
      legs.push(c === 0n ? 1n : c > 10n ** 21n ? 10n ** 21n : c)
    }
    const cases: [bigint, bigint][] = []
    for (let i = 0; i + 1 < legs.length; i += 2) {
      cases.push([legs[i]!, legs[i + 1]!])
    }
    // Exact halves: b × 10^12 / a = k + 0.5.
    for (let k = 1n; k <= 20n; k++) cases.push([2n * SCALE, 2n * k + 1n])
    const { rows: r } = await pool.query<{ r: string | null }>(
      // × 10^-12 is exact; ÷ 10^12 would keep only ~16 digits.
      `select money.cross_rate(a::numeric * 0.000000000001,
                               b::numeric * 0.000000000001)::text as r
         from unnest($1::text[], $2::text[]) with ordinality as u(a, b, i)
        order by i`,
      [cases.map(([a]) => a.toString()), cases.map(([, b]) => b.toString())],
    )
    const got = r.map((x) => x.r)
    const want = cases.map(([a, b]) => {
      const c = crossReference(a, b)
      return c === null ? null : decimal(c)
    })
    expect(got).toEqual(want)
    // The generator really reached both rejections and real rates.
    expect(want.filter((w) => w === null).length).toBeGreaterThan(5)
    expect(want.filter((w) => w !== null).length).toBeGreaterThan(100)
  })
})

describe('fx_pair', () => {
  it('same currency: rate 1, no snapshot, even with an empty cache', async () => {
    for (const code of ['USD', 'JPY', 'KWD']) {
      expect(await pairOf(user, code, code)).toEqual({
        rate: '1',
        snapshot_id: null,
        provider_updated_at: null,
        next_update_at: null,
      })
    }
  })

  it('an empty cache: NULL (a manual rate is needed)', async () => {
    expect(await pairOf(user, 'USD', 'EUR')).toBeNull()
    expect(await pairOf(user, 'EUR', 'JPY')).toBeNull()
  })

  it('reads the snapshot: USD legs exactly, others composed and rounded once', async () => {
    const id = await snapshot('2026-12-15T00:00:01Z', {
      EUR: '0.9200',
      JPY: '156.42',
    })
    const times = {
      snapshot_id: id,
      provider_updated_at: '2026-12-15T00:00:01+00:00',
      next_update_at: '2026-12-16T00:00:01+00:00',
    }
    expect(await pairOf(user, 'USD', 'EUR')).toEqual({ rate: '0.92', ...times })
    expect(await pairOf(user, 'EUR', 'USD')).toEqual({
      rate: '1.086956521739',
      ...times,
    })
    expect(await pairOf(user, 'EUR', 'JPY')).toEqual({
      rate: '170.021739130435',
      ...times,
    })
    // Text, so no client parses a rate or an id into a float.
    expect(typeof (await pairOf(user, 'JPY', 'EUR'))?.rate).toBe('string')
  })

  it('the newest snapshot by provider time wins, not the newest row', async () => {
    const newer = await snapshot('2026-12-15T00:00:01Z', { EUR: '0.9' })
    await snapshot('2026-12-14T00:00:01Z', { EUR: '0.8' }) // inserted later
    expect(await pairOf(user, 'USD', 'EUR')).toMatchObject({
      rate: '0.9',
      snapshot_id: newer,
    })
  })

  it('never mixes snapshots: a pair falls back whole, with the older times', async () => {
    const older = await snapshot('2026-12-14T00:00:01Z', {
      EUR: '0.9',
      JPY: '150',
    })
    // The newest omits JPY (a partial answer).
    const newest = await snapshot('2026-12-15T00:00:01Z', { EUR: '0.8' })
    // EUR→JPY: both legs from the older snapshot (150 / 0.9), never the
    // newest EUR with the older JPY (150 / 0.8 = 187.5).
    expect(await pairOf(user, 'EUR', 'JPY')).toEqual({
      rate: '166.666666666667',
      snapshot_id: older,
      provider_updated_at: '2026-12-14T00:00:01+00:00',
      next_update_at: '2026-12-15T00:00:01+00:00',
    })
    expect(await pairOf(user, 'USD', 'JPY')).toMatchObject({
      rate: '150',
      snapshot_id: older,
    })
    // A pair the newest holds whole comes from it.
    expect(await pairOf(user, 'USD', 'EUR')).toMatchObject({
      rate: '0.8',
      snapshot_id: newest,
    })
    // No snapshot ever held GBP.
    expect(await pairOf(user, 'EUR', 'GBP')).toBeNull()
  })

  it('an unusable rounded rate is NULL, not clamped', async () => {
    await snapshot('2026-12-15T00:00:01Z', {
      JPY: '1000000000',
      KWD: '0.000000000001',
    })
    expect(await pairOf(user, 'JPY', 'KWD')).toBeNull() // rounds to 0
    expect(await pairOf(user, 'KWD', 'JPY')).toBeNull() // above 1e9
    expect(await pairOf(user, 'USD', 'KWD')).toMatchObject({
      rate: '0.000000000001',
    })
  })

  it.each([
    ['lowercase', 'usd', 'UNSUPPORTED_CURRENCY'],
    ['unknown', 'XXX', 'UNSUPPORTED_CURRENCY'],
    ['padded', ' USD', 'UNSUPPORTED_CURRENCY'],
    ['a number', 840, 'UNSUPPORTED_CURRENCY'],
    ['null', null, 'NULL_INPUT'],
  ])('a %s code is refused (%s), either side', async (_, bad, message) => {
    for (const [from, to] of [
      [bad, 'USD'],
      ['USD', bad],
    ]) {
      const res = await pair(user, from, to)
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ message })
    }
  })

  it('finds each leg through the (snapshot_id, quote) key', async () => {
    // fx_pair's own query, from the migration, with its two locals as
    // parameters. Seq scans off: on tables this small the planner would
    // scan anyway; the point is whether the key CAN serve the lookup
    // (with quote under another collation than the comparison, it can't).
    const migration = readFileSync(
      fileURLToPath(
        new URL(
          // fx_pair's live definition (#12 step 2 replaced #125's).
          '../../supabase/migrations/20261216100000_fx_refresher.sql',
          import.meta.url,
        ),
      ),
      'utf8',
    )
    const query = /^ {2}select s\.id, s\.provider_updated_at[\s\S]*?limit 1;$/m
      .exec(migration)![0]
      .replace(/\s+into v_snapshot\n/, '\n')
      .replace(/v_from/g, '$1::text')
      .replace(/v_to/g, '$2::text')
      .replace(/;$/, '')
    await snapshot('2026-12-15T00:00:01Z', { EUR: '0.9', JPY: '150' })
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query('set local enable_seqscan = off')
      const { rows: plan } = await client.query<{ 'QUERY PLAN': string }>(
        `explain (costs off) ${query}`,
        ['EUR', 'JPY'],
      )
      const text = plan.map((p) => p['QUERY PLAN']).join('\n')
      // Both legs (rf, rt) are read through the key with quote as an
      // index condition, whatever join order the planner picks; quote is
      // never a mere filter.
      const conditions = text.match(/Index Cond: .*quote = /g) ?? []
      expect(conditions, text).toHaveLength(2)
      expect(text).not.toMatch(/Filter: .*quote/)
      expect(text).not.toMatch(/Seq Scan on fx_snapshot_rates/)
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('takes only AccessShare locks and writes nothing', async () => {
    await snapshot('2026-12-15T00:00:01Z', { EUR: '0.9', JPY: '150' })
    const tx = await userTransaction(user)
    try {
      await tx.query('select public.fx_pair($1, $2)', ['EUR', 'JPY'])
      const { rows: locks } = await pool.query<{ rel: string; mode: string }>(
        `select l.relation::regclass::text as rel, l.mode
           from pg_catalog.pg_locks l
          where l.pid = $1 and l.locktype = 'relation'
            and l.relation in ('public.fx_snapshots'::regclass,
                               'public.fx_snapshot_rates'::regclass)`,
        [tx.pid],
      )
      expect(locks.length).toBeGreaterThan(0)
      expect(new Set(locks.map((l) => l.mode))).toEqual(
        new Set(['AccessShareLock']),
      )
      const { rows: xid } = await tx.query<{ x: string | null }>(
        'select pg_current_xact_id_if_assigned()::text as x',
      )
      expect(xid[0]!.x).toBeNull()
    } finally {
      await tx.done('rollback')
    }
  })

  it('a snapshot being written is invisible until it commits, and blocks no reader', async () => {
    const old = await snapshot('2026-12-14T00:00:01Z', { EUR: '0.9' })
    const writer = await pool.connect()
    try {
      await writer.query('begin')
      const { rows: r } = await writer.query<{ id: string; pid: number }>(
        `insert into public.fx_snapshots (provider_updated_at, next_update_at)
         values ('2026-12-15T00:00:01Z', '2026-12-16T00:00:01Z')
         returning id::text, pg_backend_pid() as pid`,
      )
      await writer.query(
        `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
         values ($1, 'EUR', 0.8)`,
        [r[0]!.id],
      )
      // The writer holds its row locks, uncommitted.
      const { rows: held } = await pool.query(
        `select 1 from pg_catalog.pg_locks
          where pid = $1 and mode = 'RowExclusiveLock' and granted
            and relation = 'public.fx_snapshot_rates'::regclass`,
        [r[0]!.pid],
      )
      expect(held).toHaveLength(1)
      // The reader answers at once, from the committed snapshot.
      expect(await pairOf(user, 'USD', 'EUR')).toMatchObject({
        rate: '0.9',
        snapshot_id: old,
      })
      await writer.query('commit')
      expect(await pairOf(user, 'USD', 'EUR')).toMatchObject({
        rate: '0.8',
        snapshot_id: r[0]!.id,
      })
    } finally {
      await writer.query('rollback').catch(() => undefined)
      writer.release()
    }
  })
})

describe('fx tables: reads, writes and grants', () => {
  it('a signed-in user (a guest too) reads both tables; anon reads nothing', async () => {
    await snapshot('2026-12-15T00:00:01Z', { EUR: '0.9' })
    const permanent = await permanentUser()
    for (const who of [user, permanent]) {
      expect(
        await rows(who, 'fx_snapshots?select=provider_updated_at'),
      ).toEqual([{ provider_updated_at: '2026-12-15T00:00:01+00:00' }])
      expect(await rows(who, 'fx_snapshot_rates?select=quote,rate')).toEqual([
        { quote: 'EUR', rate: 0.9 },
      ])
    }
    for (const table of ['fx_snapshots', 'fx_snapshot_rates']) {
      const res = await rest(null, `${table}?select=*`)
      expect(res.status).toBe(401)
    }
    const res = await pair(null, 'USD', 'EUR')
    expect(res.status).toBe(401)
  })

  it('no API user can write either table', async () => {
    const id = await snapshot('2026-12-15T00:00:01Z', { EUR: '0.9' })
    const attempts: [string, { method: string; body?: unknown }][] = [
      [
        'fx_snapshots',
        {
          method: 'POST',
          body: {
            provider_updated_at: '2026-12-16T00:00:01Z',
            next_update_at: '2026-12-17T00:00:01Z',
          },
        },
      ],
      [
        'fx_snapshot_rates',
        { method: 'POST', body: { snapshot_id: id, quote: 'JPY', rate: 150 } },
      ],
      [
        'fx_snapshot_rates?quote=eq.EUR',
        { method: 'PATCH', body: { rate: 5 } },
      ],
      ['fx_snapshot_rates?quote=eq.EUR', { method: 'DELETE' }],
      ['fx_snapshots?id=gt.0', { method: 'DELETE' }],
    ]
    for (const who of [user, null]) {
      for (const [path, init] of attempts) {
        const res = await rest(who, path, init)
        expect([401, 403], `${init.method} ${path}`).toContain(res.status)
        expect((res.body as { code?: string }).code).toBe('42501')
      }
    }
    // service_role has no grant either (the refresher writes through its
    // own definer RPCs, later).
    for (const sql of [
      `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
       values (${id}, 'JPY', 150)`,
      `update public.fx_snapshot_rates set rate = 5`,
      `delete from public.fx_snapshots`,
    ]) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query('set local role service_role')
        await expect(client.query(sql)).rejects.toMatchObject({
          code: '42501',
        })
      } finally {
        await client.query('rollback')
        client.release()
      }
    }
    expect(await pairOf(user, 'USD', 'EUR')).toMatchObject({ rate: '0.9' })
  })
})

describe('fx tables: constraints', () => {
  const T = '2026-12-15T00:00:01Z'
  const NEXT = '2026-12-16T00:00:01Z'

  async function insertSnapshot(updated: string, next: string) {
    return pool.query(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values ($1, $2)`,
      [updated, next],
    )
  }

  it.each([
    ['an infinite update time', 'infinity', NEXT],
    ['a -infinite update time', '-infinity', NEXT],
    ['an infinite next update', T, 'infinity'],
    ['a next update before the update', T, '2026-12-15T00:00:00Z'],
    ['a next update past updated + 25 h', T, '2026-12-16T01:00:02Z'],
  ])('refuses %s', async (_, updated, next) => {
    await expect(insertSnapshot(updated, next)).rejects.toMatchObject({
      code: '23514',
    })
  })

  it('accepts next update = updated and = updated + 25 h; refuses a duplicate update time', async () => {
    await insertSnapshot(T, T)
    await insertSnapshot('2026-12-14T00:00:01Z', '2026-12-15T01:00:01Z')
    await expect(insertSnapshot(T, NEXT)).rejects.toMatchObject({
      code: '23505',
    })
  })

  it('refuses an infinite fetched_at', async () => {
    await expect(
      pool.query(
        `insert into public.fx_snapshots
           (provider_updated_at, next_update_at, fetched_at)
         values ($1, $2, 'infinity')`,
        [T, NEXT],
      ),
    ).rejects.toMatchObject({ code: '23514' })
  })

  it.each([
    ['NaN', 'EUR', 'NaN', '23514'],
    ['Infinity', 'EUR', 'Infinity', '23514'],
    ['-Infinity', 'EUR', '-Infinity', '23514'],
    ['zero', 'EUR', '0', '23514'],
    ['negative', 'EUR', '-0.5', '23514'],
    ['above 1e9', 'EUR', '1000000000.000000000001', '23514'],
    ['13 decimals', 'EUR', '0.0000000000001', '23514'],
    ['USD itself', 'USD', '1', '23514'],
    ['an unsupported quote', 'XXX', '1', '22023'],
    ['a lowercase quote', 'eur', '1', '22023'],
  ])('a rate row with %s is refused', async (_, quote, rate, code) => {
    const { rows: r } = await insertSnapshot(T, NEXT).then(() =>
      pool.query<{ id: string }>('select id::text from public.fx_snapshots'),
    )
    await expect(
      pool.query(
        `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
         values ($1, $2, $3::numeric)`,
        [r[0]!.id, quote, rate],
      ),
    ).rejects.toMatchObject({ code })
  })

  it('accepts the bounds: 1e9 and 1e-12', async () => {
    await snapshot(T, { JPY: '1000000000', KWD: '0.000000000001' })
  })

  it('a rate row needs its snapshot', async () => {
    await expect(
      pool.query(
        `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
         values (-1, 'EUR', 1)`,
      ),
    ).rejects.toMatchObject({ code: '23503' })
  })
})

describe('fx_pair errors', () => {
  it('a missing argument is a PostgREST 404 (no such signature), not a rate', async () => {
    const res = await rpc(user, 'fx_pair', { p_from: 'USD' })
    expect(res.status).toBe(404)
  })

  it('an unsupported code says UNSUPPORTED_CURRENCY', async () => {
    expectError(await pair(user, 'ABC', 'USD'), '22023', 'UNSUPPORTED_CURRENCY')
  })
})
