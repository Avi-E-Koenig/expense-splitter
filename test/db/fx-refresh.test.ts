// The FX refresher's DB side (#12 step 2, docs/fx.md §4): fx_refresh_state
// and the three service_role RPCs (fx_claim_refresh, fx_apply_snapshot,
// fx_record_failure). Calls go through PostgREST as service_role, as the
// route makes them, or through a pool client with `set local role
// service_role` where a test must hold a transaction open. Time is the DB
// clock: tests move the state's timestamps (as the owner) instead of
// waiting.
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { anonymousUser, rest, serviceRpc, type User } from './api'
import { rpc } from './groups'
import { stillPending, waitsOnLock } from './ledger'
import { pool } from './pool'
import { body, nullable, str } from '../body'

type State = {
  lease_token: string | null
  lease_until: Date | null
  last_attempt_at: Date | null
  last_success_at: Date | null
  failures: number
  breaker_until: Date | null
  last_error_code: string | null
  month_key: string | null
  attempts_month: number
}

const HOUR = 3600_000
const iso = (ms: number) => new Date(ms).toISOString()

async function dbNow(): Promise<number> {
  const { rows } = await pool.query<{ t: Date }>('select now() as t')
  return rows[0]!.t.getTime()
}

async function reset() {
  await pool.query('delete from public.fx_snapshot_rates')
  await pool.query('delete from public.fx_snapshot_quarantine')
  await pool.query('delete from public.fx_snapshots')
  await pool.query(
    `update public.fx_refresh_state
        set lease_token = null, lease_until = null, last_attempt_at = null,
            last_success_at = null, failures = 0, breaker_until = null,
            last_error_code = null, month_key = null, attempts_month = 0`,
  )
}

async function state(): Promise<State> {
  const { rows } = await pool.query<State>(
    'select * from public.fx_refresh_state',
  )
  expect(rows).toHaveLength(1)
  return rows[0]!
}

/** Move the state as the owner (the clock stands still for nobody). */
async function setState(sql: string) {
  await pool.query(`update public.fx_refresh_state set ${sql}`)
}

async function claim(lease = 60): Promise<string | null> {
  const res = await serviceRpc('fx_claim_refresh', { p_lease_seconds: lease })
  return body('claim', res, nullable(str))
}

function apply(
  token: string | null,
  updated: string,
  next: string,
  rates: unknown,
) {
  return serviceRpc('fx_apply_snapshot', {
    p_token: token,
    p_provider_updated_at: updated,
    p_next_update_at: next,
    p_rates: rates,
  })
}

function fail(token: string | null, code: unknown) {
  return serviceRpc('fx_record_failure', { p_token: token, p_code: code })
}

function expectRefused(
  res: { status: number; body: unknown },
  message: string,
  detail?: string,
) {
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect(res.body).toMatchObject(
    detail === undefined ? { message } : { message, details: detail },
  )
}

async function snapshotRows() {
  const { rows } = await pool.query<{
    id: string
    provider_updated_at: Date
    next_update_at: Date
    rates: Record<string, string>
  }>(
    `select s.id::text, s.provider_updated_at, s.next_update_at,
            coalesce(jsonb_object_agg(r.quote, r.rate::text)
                       filter (where r.quote is not null), '{}') as rates
       from public.fx_snapshots s
       left join public.fx_snapshot_rates r on r.snapshot_id = s.id
      group by s.id order by s.provider_updated_at`,
  )
  return rows
}

/** A claim, then a provider answer dated `updatedMs`, applied. */
async function refreshedAt(updatedMs: number, rates = { EUR: '0.92' }) {
  const token = await claim()
  expect(token).not.toBeNull()
  const res = await apply(token, iso(updatedMs), iso(updatedMs + 24 * HOUR), {
    USD: '1',
    ...rates,
  })
  expect(res.status).toBe(200)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Hold the state row's lock in an owner transaction (what a concurrent
 * refresher RPC holds), and start `sql` as service_role on another
 * connection, which must queue behind it. Returns the waiter's outcome
 * (a value or the error, never a rejection) and the holder, to release.
 */
async function queuedBehindLock(sql: string, params: unknown[]) {
  const holder = await pool.connect()
  let waiter: PoolClient | undefined
  let outcome:
    Promise<{ value: unknown; error: { message?: string } | null }> | undefined
  // Ends both transactions and releases both connections, whatever state
  // they reached: the holder first (rolled back), so a queued waiter can
  // finish before its own end (rolled back unless the test commits it).
  const finish = async (waiterEnd: 'commit' | 'rollback' = 'rollback') => {
    await holder.query('rollback').catch(() => {})
    await outcome
    await waiter?.query(waiterEnd).catch(() => {})
    holder.release()
    waiter?.release()
  }
  try {
    waiter = await pool.connect()
    await holder.query('begin')
    await holder.query('select 1 from public.fx_refresh_state for update')
    const pid = (
      await waiter.query<{ pid: number }>('select pg_backend_pid() as pid')
    ).rows[0]!.pid
    await waiter.query('begin')
    await waiter.query('set local role service_role')
    outcome = waiter.query<{ r: unknown }>(sql, params).then(
      (res) => ({ value: res.rows[0]!.r, error: null }),
      (error: { message?: string }) => ({ value: null, error }),
    )
    // Postgres says the waiter is blocked on the holder's row lock.
    expect(await waitsOnLock(pid, 'transactionid')).toBe(true)
  } catch (error) {
    await finish()
    throw error
  }
  return { outcome: outcome!, holder, finish }
}

let user: User

beforeAll(async () => {
  user = await anonymousUser()
})
beforeEach(reset)
afterAll(reset)

describe('privileges', () => {
  it.each([
    ['fx_claim_refresh', { p_lease_seconds: 60 }],
    [
      'fx_apply_snapshot',
      {
        p_token: randomUUID(),
        p_provider_updated_at: iso(Date.now()),
        p_next_update_at: iso(Date.now() + HOUR),
        p_rates: { EUR: '1' },
      },
    ],
    ['fx_record_failure', { p_token: randomUUID(), p_code: 'x' }],
  ])('%s: refused for anon and authenticated', async (name, body) => {
    for (const who of [null, user]) {
      const res = await rpc(who, name, body)
      expect(res.status, `${name} as ${who ? 'user' : 'anon'}`).toBeOneOf([
        401, 403,
      ])
      expect(res.body).toMatchObject({ code: '42501' })
    }
    // Nothing happened: no claim was counted.
    expect((await state()).attempts_month).toBe(0)
  })

  it('users cannot read or write the state, or write either cache table', async () => {
    const read = await rest(user, 'fx_refresh_state?select=*')
    expect(read.status).toBeGreaterThanOrEqual(400)
    for (const [table, row] of [
      ['fx_refresh_state', { failures: 9 }],
      [
        'fx_snapshots',
        {
          provider_updated_at: iso(Date.now()),
          next_update_at: iso(Date.now()),
        },
      ],
      ['fx_snapshot_rates', { snapshot_id: 1, quote: 'EUR', rate: 1 }],
    ] as const) {
      const res = await rest(user, table, { method: 'POST', body: row })
      expect(res.status, table).toBeGreaterThanOrEqual(400)
    }
    expect(await state()).toMatchObject({ failures: 0 })
    expect(await snapshotRows()).toEqual([])
  })

  it('service_role cannot touch the state table directly either', async () => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query('set local role service_role')
      await expect(
        client.query('update public.fx_refresh_state set failures = 9'),
      ).rejects.toMatchObject({ code: '42501' })
    } finally {
      await client.query('rollback')
      client.release()
    }
  })
})

describe('fx_claim_refresh', () => {
  it('a first run gets a token and counts the attempt', async () => {
    const before = await dbNow()
    const token = await claim(60)
    expect(token).toMatch(/^[0-9a-f-]{36}$/)
    const s = await state()
    expect(s.lease_token).toBe(token)
    expect(s.attempts_month).toBe(1)
    expect(s.month_key).toBe(new Date(before).toISOString().slice(0, 7))
    expect(s.last_attempt_at!.getTime()).toBeGreaterThanOrEqual(before - 1000)
    // The lease is the requested length, on the DB clock.
    expect(s.lease_until!.getTime() - s.last_attempt_at!.getTime()).toBe(60_000)
  })

  it('a live lease: NULL, and nothing counted', async () => {
    expect(await claim()).not.toBeNull()
    expect(await claim()).toBeNull()
    expect((await state()).attempts_month).toBe(1)
  })

  it('a live lease alone blocks a claim, past the cooldown', async () => {
    // Only the lease rule can say no here: the last attempt is 16 minutes
    // old, nothing is cached, the breaker is closed, the budget is open.
    const token = randomUUID()
    const month = new Date(await dbNow()).toISOString().slice(0, 7)
    await setState(
      `lease_token = '${token}', lease_until = now() + interval '1 minute',
       last_attempt_at = now() - interval '16 minutes',
       month_key = '${month}', attempts_month = 3`,
    )
    expect(await claim()).toBeNull()
    expect(await state()).toMatchObject({
      lease_token: token,
      attempts_month: 3,
    })
  })

  it('a claim that queued on the lock dates its lease from when it ran', async () => {
    let released = 0
    const q = await queuedBehindLock(
      'select public.fx_claim_refresh(60) as r',
      [],
    )
    try {
      await sleep(1500)
      released = (
        await q.holder.query<{ t: Date }>('select clock_timestamp() as t')
      ).rows[0]!.t.getTime()
      await q.holder.query('commit')
      const { value, error } = await q.outcome
      expect(error).toBeNull()
      expect(value).not.toBeNull()
    } finally {
      await q.finish('commit')
    }
    const s = await state()
    // From when it ran, not its transaction's start 1.5 s earlier (its
    // lease would be that much shorter, or already over).
    expect(s.last_attempt_at!.getTime()).toBeGreaterThanOrEqual(released)
    expect(s.lease_until!.getTime() - s.last_attempt_at!.getTime()).toBe(60_000)
  })

  it('two concurrent claims: the second waits on the row lock, then loses', async () => {
    const a = await pool.connect()
    const b = await pool.connect()
    try {
      for (const c of [a, b]) {
        await c.query('begin')
        await c.query('set local role service_role')
      }
      const bPid = (
        await b.query<{ pid: number }>('select pg_backend_pid() as pid')
      ).rows[0]!.pid
      const first = (
        await a.query<{ t: string | null }>(
          'select public.fx_claim_refresh(60) as t',
        )
      ).rows[0]!.t
      expect(first).not.toBeNull()
      const second = b.query<{ t: string | null }>(
        'select public.fx_claim_refresh(60) as t',
      )
      // Postgres says B is blocked on A's row (FOR UPDATE), not just slow.
      expect(await waitsOnLock(bPid, 'transactionid')).toBe(true)
      expect(await stillPending(second)).toBe(true)
      await a.query('commit')
      expect((await second).rows[0]!.t).toBeNull()
      await b.query('commit')
    } finally {
      await a.query('rollback').catch(() => {})
      await b.query('rollback').catch(() => {})
      a.release()
      b.release()
    }
    const s = await state()
    expect(s.attempts_month).toBe(1)
  })

  it('an expired lease no longer blocks (a crashed run frees the slot)', async () => {
    const token = await claim()
    await setState(
      `lease_until = now() - interval '1 second',
       last_attempt_at = now() - interval '16 minutes'`,
    )
    const next = await claim()
    expect(next).not.toBeNull()
    expect(next).not.toBe(token)
  })

  it('15-minute cooldown after any attempt, then allowed', async () => {
    const token = await claim()
    expect((await fail(token, 'PROVIDER_TIMEOUT')).status).toBe(200)
    expect(await claim()).toBeNull()
    await setState(`last_attempt_at = now() - interval '14 minutes 59 seconds'`)
    expect(await claim()).toBeNull()
    await setState(`last_attempt_at = now() - interval '15 minutes'`)
    expect(await claim()).not.toBeNull()
  })

  it('an attempt time ahead of the clock counts as now', async () => {
    await setState(`last_attempt_at = now() + interval '1 day'`)
    expect(await claim()).toBeNull()
  })

  it('not before the newest snapshot is due', async () => {
    const now = await dbNow()
    await refreshedAt(now - HOUR) // next update: now + 23 h
    await setState(`last_attempt_at = now() - interval '1 hour'`)
    expect(await claim()).toBeNull()
    // Its next update has passed: due.
    await pool.query(
      `update public.fx_snapshots
          set next_update_at = provider_updated_at + interval '30 minutes'`,
    )
    expect(await claim()).not.toBeNull()
  })

  it('due is the newest snapshot by provider time, not by row', async () => {
    const now = await dbNow()
    await refreshedAt(now - 2 * HOUR) // next: now + 22 h
    // An older answer stored later (as the owner): it is past due, but
    // the newest decides.
    await pool.query(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() - interval '2 days', now() - interval '1 day')`,
    )
    await setState(`last_attempt_at = now() - interval '1 hour'`)
    expect(await claim()).toBeNull()
  })

  it('a snapshot dated in the future is not trusted: it never blocks', async () => {
    await pool.query(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() + interval '1 day', now() + interval '2 days')`,
    )
    expect(await claim()).not.toBeNull()
  })

  it('recovers past an untrusted future snapshot: claim, apply, then fx_pair serves the recovery', async () => {
    // A bad row (or a clock that went back): dated a day ahead, with a rate.
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() + interval '1 day', now() + interval '2 days')
       returning id::text`,
    )
    await pool.query(
      `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
       values ($1, 'EUR', 0.5)`,
      [rows[0]!.id],
    )
    const now = await dbNow()
    const token = await claim()
    expect(token).not.toBeNull()
    const res = await apply(token, iso(now - HOUR), iso(now + 23 * HOUR), {
      EUR: '0.92',
    })
    expect(res.status).toBe(200)
    const recovered = (res.body as { snapshot_id: string }).snapshot_id
    expect(
      (await rpc(user, 'fx_pair', { p_from: 'USD', p_to: 'EUR' })).body,
    ).toMatchObject({ rate: '0.92', snapshot_id: recovered })
    // The recovered snapshot now decides "due": no more claims (or budget)
    // until its next update.
    await setState(`last_attempt_at = now() - interval '1 hour'`)
    expect(await claim()).toBeNull()
    expect((await state()).attempts_month).toBe(1)
  })

  it('a recovery quarantines the future row for good: once the clock catches up it is never served, due or ordering', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() + interval '1 day', now() + interval '2 days')
       returning id::text`,
    )
    const bad = rows[0]!.id
    await pool.query(
      `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
       values ($1, 'EUR', 0.5)`,
      [bad],
    )
    const now = await dbNow()
    const res = await apply(
      await claim(),
      iso(now - HOUR),
      iso(now + 23 * HOUR),
      { EUR: '0.92' },
    )
    expect(res.status).toBe(200)
    const recovered = (res.body as { snapshot_id: string }).snapshot_id
    const { rows: q } = await pool.query(
      'select snapshot_id::text, superseded_by::text from public.fx_snapshot_quarantine',
    )
    expect(q).toEqual([{ snapshot_id: bad, superseded_by: recovered }])

    // The clock catches up (moved as the owner): the bad row is now dated
    // 30 minutes ago, newer than the recovery, with a next update 20 h out;
    // the recovery's own next update has passed.
    await pool.query(
      `update public.fx_snapshots
          set provider_updated_at = now() - interval '30 minutes',
              next_update_at = now() + interval '20 hours'
        where id = $1`,
      [bad],
    )
    await pool.query(
      `update public.fx_snapshots
          set next_update_at = provider_updated_at + interval '1 minute'
        where id = $1`,
      [recovered],
    )
    // Never served: the recovery still is.
    expect(
      (await rpc(user, 'fx_pair', { p_from: 'USD', p_to: 'EUR' })).body,
    ).toMatchObject({ rate: '0.92', snapshot_id: recovered })
    // Never "due" (its next update is 20 h out): the recovery decides, so
    // a refresh is due now.
    await setState(`last_attempt_at = now() - interval '1 hour'`)
    const token = await claim()
    expect(token).not.toBeNull()
    // Never ordering: an answer older than the bad row's (moved) time but
    // newer than the recovery is accepted, and then served.
    const next = await apply(token, iso(now - 45 * 60_000), iso(now + HOUR), {
      EUR: '0.95',
    })
    expect(next.status).toBe(200)
    expect(
      (await rpc(user, 'fx_pair', { p_from: 'USD', p_to: 'EUR' })).body,
    ).toMatchObject({
      rate: '0.95',
      snapshot_id: (next.body as { snapshot_id: string }).snapshot_id,
    })
    // History stays whole: the bad row and its rate are still there.
    expect((await snapshotRows()).map((r) => r.id)).toContain(bad)
  })

  it("a real answer at exactly a quarantined row's time is stored and served (round 3)", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() + interval '1 day', now() + interval '2 days')
       returning id::text`,
    )
    const bad = rows[0]!.id
    await pool.query(
      `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
       values ($1, 'EUR', 0.5)`,
      [bad],
    )
    const now = await dbNow()
    expect(
      (
        await apply(await claim(), iso(now - HOUR), iso(now + 23 * HOUR), {
          EUR: '0.92',
        })
      ).status,
    ).toBe(200)
    const { rows: flags } = await pool.query(
      'select quarantined from public.fx_snapshots where id = $1',
      [bad],
    )
    expect(flags).toEqual([{ quarantined: true }])

    // The clock catches up: the bad row is now dated 30 minutes ago, and
    // the provider's real answer carries exactly that time.
    const t = now - 30 * 60_000
    await pool.query(
      `update public.fx_snapshots
          set provider_updated_at = $2, next_update_at = $3
        where id = $1`,
      [bad, iso(t), iso(t + HOUR)],
    )
    const token = randomUUID()
    await setState(
      `lease_token = '${token}', lease_until = now() + interval '1 minute'`,
    )
    const res = await apply(token, iso(t), iso(t + 24 * HOUR), { EUR: '0.95' })
    expect(res.status).toBe(200) // not a 23505 on the old global unique
    expect(
      (await rpc(user, 'fx_pair', { p_from: 'USD', p_to: 'EUR' })).body,
    ).toMatchObject({
      rate: '0.95',
      snapshot_id: (res.body as { snapshot_id: string }).snapshot_id,
    })
    // Among live snapshots the time is still unique: by name in the RPC,
    // and by the partial index underneath.
    await setState(
      `lease_token = '${token}', lease_until = now() + interval '1 minute'`,
    )
    expectRefused(
      await apply(token, iso(t), iso(t + HOUR), { EUR: '0.96' }),
      'SNAPSHOT_NOT_NEWER',
    )
    await expect(
      pool.query(
        `insert into public.fx_snapshots (provider_updated_at, next_update_at)
         values ($1, $2)`,
        [iso(t), iso(t + HOUR)],
      ),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('queuedBehindLock cleans up when its lock assertion fails', async () => {
    // A statement that never queues: the helper's lock assertion fails.
    await expect(queuedBehindLock('select 1 as r', [])).rejects.toThrow()
    // Both transactions ended: the row is free, and the pool has no
    // checked-out connection left behind.
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(
        'select 1 from public.fx_refresh_state for update nowait',
      )
    } finally {
      await client.query('rollback')
      client.release()
    }
    expect(pool.totalCount - pool.idleCount).toBe(0)
  })

  it('ordering still holds among trusted snapshots', async () => {
    // Within the skew: trusted, so an older answer is refused.
    await pool.query(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() + interval '4 minutes', now() + interval '1 hour')`,
    )
    const now = await dbNow()
    // Not due (its next update is ahead), so hand the lease out directly.
    const token = randomUUID()
    await setState(
      `lease_token = '${token}', lease_until = now() + interval '1 minute'`,
    )
    expectRefused(
      await apply(token, iso(now - HOUR), iso(now + HOUR), { EUR: '1' }),
      'SNAPSHOT_NOT_NEWER',
    )
  })

  it('a snapshot just within the skew is trusted', async () => {
    await pool.query(
      `insert into public.fx_snapshots (provider_updated_at, next_update_at)
       values (now() + interval '4 minutes', now() + interval '1 day')`,
    )
    expect(await claim()).toBeNull()
  })

  it('budget: 60 attempts per UTC month, then NULL until the month turns', async () => {
    const month = new Date(await dbNow()).toISOString().slice(0, 7)
    await setState(`month_key = '${month}', attempts_month = 59`)
    expect(await claim()).not.toBeNull()
    expect((await state()).attempts_month).toBe(60)
    await setState(
      `lease_token = null, lease_until = null,
       last_attempt_at = now() - interval '1 hour'`,
    )
    expect(await claim()).toBeNull()
    expect((await state()).attempts_month).toBe(60)
    // Last month's count doesn't carry over.
    await setState(`month_key = '1999-01'`)
    expect(await claim()).not.toBeNull()
    expect(await state()).toMatchObject({ month_key: month, attempts_month: 1 })
  })

  it.each([
    [null, 'NULL_INPUT'],
    [9, 'LEASE_SECONDS_INVALID'],
    [301, 'LEASE_SECONDS_INVALID'],
  ])('lease of %s seconds: %s', async (lease, message) => {
    const res = await serviceRpc('fx_claim_refresh', { p_lease_seconds: lease })
    expectRefused(res, message)
    expect((await state()).attempts_month).toBe(0)
  })
})

describe('fx_apply_snapshot', () => {
  it('stores the supported quotes, drops USD and unknown codes, releases the lease', async () => {
    const now = await dbNow()
    const token = await claim()
    const res = await apply(token, iso(now - HOUR), iso(now + 23 * HOUR), {
      USD: 1,
      EUR: '0.9200',
      JPY: '156.42',
      KWD: '0.307512345678',
      XYZ: 'not a rate', // unknown: ignored unread
      BTC: -1,
      usd: '2',
    })
    expect(res.status).toBe(200)
    const body = res.body as { snapshot_id: string; quotes: number }
    expect(body.quotes).toBe(3)
    const [snap] = await snapshotRows()
    expect(snap).toMatchObject({
      id: body.snapshot_id,
      rates: { EUR: '0.9200', JPY: '156.42', KWD: '0.307512345678' },
    })
    expect(snap!.provider_updated_at.getTime()).toBe(now - HOUR)
    const s = await state()
    expect(s).toMatchObject({
      lease_token: null,
      lease_until: null,
      failures: 0,
      last_error_code: null,
    })
    expect(s.last_success_at).not.toBeNull()
    // The read path sees it.
    const pair = await rpc(user, 'fx_pair', { p_from: 'USD', p_to: 'EUR' })
    expect(pair.body).toMatchObject({
      rate: '0.92',
      snapshot_id: body.snapshot_id,
    })
  })

  it('caps next_update_at at updated + 25 h', async () => {
    const now = await dbNow()
    const token = await claim()
    expect(
      (await apply(token, iso(now - HOUR), iso(now + 100 * HOUR), { EUR: '1' }))
        .status,
    ).toBe(200)
    const [snap] = await snapshotRows()
    expect(snap!.next_update_at.getTime()).toBe(now - HOUR + 25 * HOUR)
  })

  it('a success resets the failure count', async () => {
    await setState(`failures = 3, last_error_code = 'PROVIDER_TIMEOUT'`)
    await refreshedAt((await dbNow()) - HOUR)
    expect(await state()).toMatchObject({ failures: 0, last_error_code: null })
  })

  it('exactly 1e9 is a stored rate; a missing supported quote is just absent', async () => {
    const now = await dbNow()
    const token = await claim()
    const res = await apply(token, iso(now), iso(now + HOUR), {
      KRW: '1000000000',
    })
    expect(res.status).toBe(200)
    expect((await snapshotRows())[0]!.rates).toEqual({ KRW: '1000000000' })
  })

  it.each([
    ['zero', '0'],
    ['zero with decimals', '0.000'],
    ['negative', '-1'],
    ['a JSON number', 0.92],
    ['exponent', '9.2e-1'],
    ['leading dot', '.92'],
    ['leading zero', '00.92'],
    ['13 decimals', '0.9200000000001'],
    ['above 1e9', '1000000000.000000000001'],
    ['11 integer digits', '10000000000'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
    ['spaces', ' 0.92'],
    ['null', null],
    ['an object', { v: '0.92' }],
  ])(
    'a supported quote with a bad rate (%s) rejects the whole snapshot',
    async (_, bad) => {
      const now = await dbNow()
      const token = await claim()
      const res = await apply(token, iso(now), iso(now + HOUR), {
        EUR: bad,
        JPY: '156',
      })
      expectRefused(res, 'INVALID_RATE', 'EUR')
      expect(await snapshotRows()).toEqual([])
      // Rolled back whole: the lease is still held, for fx_record_failure.
      expect((await state()).lease_token).toBe(token)
    },
  )

  it.each([
    ['only USD', { USD: '1' }, 'NO_RATES'],
    ['only unknown codes', { XYZ: '1', ABC: '2' }, 'NO_RATES'],
    ['empty', {}, 'NO_RATES'],
    ['an array', ['EUR', '0.9'], 'INVALID_RATES'],
    ['a string', 'EUR=0.9', 'INVALID_RATES'],
  ])('%s: %s', async (_, rates, message) => {
    const now = await dbNow()
    const token = await claim()
    expectRefused(await apply(token, iso(now), iso(now + HOUR), rates), message)
    expect(await snapshotRows()).toEqual([])
  })

  it('rejects provider times from the future, past the 5-minute skew', async () => {
    const now = await dbNow()
    const token = await claim()
    expectRefused(
      await apply(token, iso(now + 6 * 60_000), iso(now + 2 * HOUR), {
        EUR: '1',
      }),
      'SNAPSHOT_IN_FUTURE',
    )
    expect(
      (
        await apply(token, iso(now + 4 * 60_000), iso(now + 2 * HOUR), {
          EUR: '1',
        })
      ).status,
    ).toBe(200)
  })

  it('rejects a duplicate or an out-of-order snapshot', async () => {
    const now = await dbNow()
    await refreshedAt(now - HOUR)
    for (const updated of [now - HOUR, now - 2 * HOUR]) {
      await setState(
        `lease_token = null, lease_until = null,
         last_attempt_at = now() - interval '1 hour'`,
      )
      await pool.query(
        `update public.fx_snapshots
            set next_update_at = provider_updated_at + interval '1 minute'`,
      )
      const token = await claim()
      expect(token).not.toBeNull()
      expectRefused(
        await apply(token, iso(updated), iso(updated + HOUR), { EUR: '0.5' }),
        'SNAPSHOT_NOT_NEWER',
      )
    }
    expect(await snapshotRows()).toHaveLength(1)
  })

  it.each([
    ['next update equal to the update', 0],
    ['next update before the update', -1000],
  ])('rejects times: %s', async (_, delta) => {
    const now = await dbNow()
    const token = await claim()
    expectRefused(
      await apply(token, iso(now), iso(now + delta), { EUR: '1' }),
      'INVALID_TIMES',
    )
  })

  it('rejects infinite times', async () => {
    const token = await claim()
    expectRefused(
      await apply(token, '-infinity', 'infinity', { EUR: '1' }),
      'INVALID_TIMES',
    )
  })
})

describe('lease fencing', () => {
  const closers = {
    apply: async (token: string | null) => {
      const now = await dbNow()
      return apply(token, iso(now), iso(now + HOUR), { EUR: '1' })
    },
    fail: (token: string | null) => fail(token, 'PROVIDER_TIMEOUT'),
  }

  it.each(Object.keys(closers) as (keyof typeof closers)[])(
    '%s: a foreign token, an expired lease, a released lease and no lease are all refused',
    async (name) => {
      const close = closers[name]
      const token = await claim()
      expectRefused(await close(randomUUID()), 'LEASE_NOT_HELD')

      await setState(`lease_until = now() - interval '1 second'`)
      expectRefused(await close(token), 'LEASE_NOT_HELD')

      await setState(`lease_until = now() + interval '1 minute'`)
      expect((await close(token)).status).toBe(200) // the holder, in time
      expectRefused(await close(token), 'LEASE_NOT_HELD') // released

      expectRefused(await close(null), 'NULL_INPUT')
      expect(await snapshotRows()).toHaveLength(name === 'apply' ? 1 : 0)
    },
  )

  it.each([
    [
      'apply',
      'select public.fx_apply_snapshot($1, $2, $3, $4::jsonb) as r',
      (token: string, now: number) => [
        token,
        iso(now - HOUR),
        iso(now + HOUR),
        JSON.stringify({ EUR: '1' }),
      ],
    ],
    [
      'fail',
      'select public.fx_record_failure($1, $2) as r',
      (token: string) => [token, 'PROVIDER_TIMEOUT'],
    ],
  ] as const)(
    '%s that queued on the lock past the lease expiry: LEASE_NOT_HELD',
    async (_, sql, args) => {
      const token = (await claim())!
      await setState(`lease_until = clock_timestamp() + interval '2 seconds'`)
      const now = await dbNow()
      // Starts (and its transaction's now()) while the lease is live.
      const q = await queuedBehindLock(sql, args(token, now))
      try {
        await sleep(2500) // the lease expires while it waits
        await q.holder.query('commit')
        const { error } = await q.outcome
        expect(error).toMatchObject({ message: 'LEASE_NOT_HELD' })
      } finally {
        await q.finish()
      }
      expect(await snapshotRows()).toEqual([])
      expect(await state()).toMatchObject({ failures: 0, lease_token: token })
    },
  )

  it('an expired run cannot overwrite the run that took over', async () => {
    const old = await claim()
    await setState(
      `lease_until = now() - interval '1 second',
       last_attempt_at = now() - interval '16 minutes'`,
    )
    const current = await claim()
    expectRefused(await closers.fail(old), 'LEASE_NOT_HELD')
    expect((await state()).lease_token).toBe(current)
  })
})

describe('fx_record_failure', () => {
  it.each([
    'quota-reached',
    'invalid-key',
    'inactive-account',
    'MISSING_KEY',
    'INVALID_KEY_FORMAT',
  ])('%s opens the breaker for 24 h', async (code) => {
    const token = await claim()
    const res = await fail(token, code)
    expect(res.status).toBe(200)
    const s = await state()
    expect(s).toMatchObject({
      lease_token: null,
      failures: 1,
      last_error_code: code,
    })
    expect(new Date(res.body as string).getTime()).toBe(
      s.breaker_until!.getTime(),
    )
    // 24 h from the failure (a later transaction than the claim).
    const open = s.breaker_until!.getTime() - s.last_attempt_at!.getTime()
    expect(open).toBeGreaterThanOrEqual(24 * HOUR)
    expect(open).toBeLessThan(24 * HOUR + 10_000)
    // Past the cooldown, still closed: the breaker decides.
    await setState(`last_attempt_at = now() - interval '23 hours 59 minutes'`)
    expect(await claim()).toBeNull()
    await setState(`breaker_until = now() - interval '1 second'`)
    expect(await claim()).not.toBeNull()
  })

  it.each([
    'PROVIDER_TIMEOUT',
    'PROVIDER_UNAVAILABLE',
    'INVALID_RESPONSE',
    'unsupported-code',
    'malformed-request',
    'SNAPSHOT_NOT_NEWER',
  ])('%s is transient: no breaker, only the cooldown', async (code) => {
    const token = await claim()
    const res = await fail(token, code)
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
    expect(await state()).toMatchObject({
      breaker_until: null,
      failures: 1,
      last_error_code: code,
      lease_token: null,
    })
    await setState(`last_attempt_at = now() - interval '15 minutes'`)
    expect(await claim()).not.toBeNull()
  })

  it('a transient failure after an expired breaker reports it closed', async () => {
    await setState(`breaker_until = now() - interval '1 hour'`)
    const res = await fail(await claim(), 'PROVIDER_TIMEOUT')
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })

  it('consecutive failures count up', async () => {
    for (let i = 1; i <= 3; i++) {
      const token = await claim()
      await fail(token, 'PROVIDER_TIMEOUT')
      expect((await state()).failures).toBe(i)
      await setState(`last_attempt_at = now() - interval '15 minutes'`)
    }
  })

  it.each([
    ['text with spaces', 'timeout after 10 s'],
    ['too long', 'x'.repeat(41)],
    ['empty', ''],
    ['a URL', 'https://v6.exchangerate-api.com/v6/KEY'],
  ])('refuses a code that is %s', async (_, code) => {
    const token = await claim()
    expectRefused(await fail(token, code), 'FAILURE_CODE_INVALID')
    expect((await state()).lease_token).toBe(token)
  })
})
