// Currency rebase (#20, docs/fx.md §9): preview_currency_rebase and
// rebase_group_currency as real users, the read-time composition behind
// group_balances and the snapshot, and update_expense on rows saved
// before a rebase. Plus the differentials: ledger_round_half_even ↔
// money.round_half_even, ledger_compose ↔ an exact BigInt reference, and
// the composed split allocation ↔ money.allocate.
//
// The FX cache is written as the table owner (pool), as fx-writes.test.ts
// does. Every test starts from an empty cache and the file leaves it so.
import { randomUUID } from 'node:crypto'
import fc from 'fast-check'
import {
  permanentUser,
  anonymousUser,
  rows,
  type ApiResult,
  type User,
} from './api'
import { addMember, expectError, newGroup, rpc } from './groups'
import { pgError } from './ledger'
import {
  nets,
  otherCategory,
  seededGroup,
  snapshot as readSnapshot,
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
  num,
  obj,
  optional,
  recordOf,
  str,
  unknownValue,
  type Check,
  type Infer,
} from '../body'
import { allocate } from '@/lib/money/allocate'

const HOUR = 3600_000
const MAX_TX = 999_999_999_999_999n
const today = () => new Date().toISOString().slice(0, 10)

// ------------------------------------------------------------ the cache

async function clearCache() {
  await pool.query('delete from public.currency_rebases')
  await pool.query('delete from public.fx_snapshot_rates')
  await pool.query('delete from public.fx_snapshot_quarantine')
  await pool.query('delete from public.fx_snapshots')
}

/** A snapshot (1 USD = rate X) dated `ageMs` ago, next update 24 h after. */
async function fxSnapshot(
  ageMs: number,
  rates: Record<string, string>,
): Promise<string> {
  const updated = new Date(Date.now() - ageMs)
  const next = new Date(updated.getTime() + 24 * HOUR)
  const { rows: r } = await pool.query<{ id: string }>(
    `insert into public.fx_snapshots (provider_updated_at, next_update_at)
     values ($1, $2) returning id::text`,
    [updated.toISOString(), next.toISOString()],
  )
  const id = r[0]!.id
  for (const [quote, rate] of Object.entries(rates)) {
    await pool.query(
      `insert into public.fx_snapshot_rates (snapshot_id, quote, rate)
       values ($1, $2, $3::numeric)`,
      [id, quote, rate],
    )
  }
  return id
}

const RATES = { EUR: '0.8', GBP: '0.5', JPY: '150', KWD: '0.3' }

// ------------------------------------------------------------- fixtures

type Group = { id: string; me: string; b: string; c: string }

let owner: User
let bob: User
let category: string
let groupsOfOwner = 0

/** Owner `me`, B (linked to `bob`), C (name only). */
async function group(currency: string): Promise<Group> {
  if (groupsOfOwner++ % 15 === 0) owner = await permanentUser()
  const g = await newGroup(owner, { p_currency: currency })
  const b = await addMember(owner, g.group_id, 'B')
  await pool.query(`update public.members set user_id = $1 where id = $2`, [
    bob.id,
    b,
  ])
  const c = await addMember(owner, g.group_id, 'C')
  return { id: g.group_id, me: g.member_id, b, c }
}

/** A 200's body, checked against `shape` (or unread, without one). */
function ok(res: ApiResult): unknown
function ok<T>(res: ApiResult, shape: Check<T>): T
function ok(res: ApiResult, shape: Check<unknown> = unknownValue) {
  return body('ok', res, shape)
}

const isSaved = obj({
  expense_id: str,
  group_amount_minor: str,
  fx_rate: str,
  fx_quote_ccy: optional(str),
  fx_epoch: optional(num),
  effective_group_amount_minor: optional(str),
  version: optional(num),
})
type Saved = Infer<typeof isSaved>
const isSavedWithShares = both(
  isSaved,
  obj({
    shares: arrayOf(obj({ member_id: str, share_minor: str, owed_minor: str })),
  }),
)
const isSavedAtEpoch = both(
  isSaved,
  obj({ group_currency: str, group_epoch: num }),
)
const isSettled = obj({ settlement_id: str })
const isDeletionPlan = obj({
  groups: arrayOf(obj({ group_id: str, unsettled: bool })),
})

async function spend(
  g: Group,
  amount: string,
  currency: string,
  over: Record<string, unknown> = {},
  who: User = owner,
): Promise<Saved> {
  return ok(
    await rpc(who, 'save_expense', {
      p_group_id: g.id,
      p_request_id: randomUUID(),
      p_amount_minor: amount,
      p_currency: currency,
      p_payer_member_id: g.me,
      p_participant_ids: [g.me, g.b, g.c],
      p_occurred_on: today(),
      p_category_id: category,
      p_description: 'Dinner',
      ...over,
    }),
    isSaved,
  )
}

async function pay(
  g: Group,
  from: string,
  to: string,
  amount: string,
  currency: string,
  over: Record<string, unknown> = {},
) {
  return rpc(owner, 'record_settlement', {
    p_group_id: g.id,
    p_request_id: randomUUID(),
    p_from_member: from,
    p_to_member: to,
    p_amount_minor: amount,
    p_currency: currency,
    p_occurred_on: today(),
    ...over,
  })
}

const isBalance = obj({
  member_id: str,
  old_net_minor: str,
  new_net_minor: str,
  reopened: bool,
})
const isPlan = obj({
  group_id: str,
  ledger_revision: str,
  epoch: num,
  rebases_left: num,
  from_currency: str,
  to_currency: str,
  rate: str,
  rate_source: literal('market', 'manual'),
  snapshot_id: nullable(str),
  provider_updated_at: nullable(str),
  stale: bool,
  balances: arrayOf(isBalance),
  reopened: arrayOf(str),
})
type Plan = Infer<typeof isPlan>
const isConfirmed = both(isPlan, obj({ rebase_id: str, replayed: bool }))

const preview = (g: Group, currency: string, manual?: string, who = owner) =>
  rpc(who, 'preview_currency_rebase', {
    p_group_id: g.id,
    p_currency: currency,
    ...(manual === undefined ? {} : { p_manual_rate: manual }),
  })

function confirmArgs(g: Group, plan: Plan, manual?: string) {
  return {
    p_group_id: g.id,
    p_request_id: randomUUID(),
    p_currency: plan.to_currency,
    p_expected_revision: plan.ledger_revision,
    p_snapshot_id: plan.snapshot_id,
    p_manual_rate: manual ?? null,
  }
}

const confirm = (args: Record<string, unknown>, who = owner) =>
  rpc(who, 'rebase_group_currency', args)

/** Preview, then confirm what it showed. */
async function rebase(g: Group, currency: string, manual?: string) {
  const plan = ok(await preview(g, currency, manual), isPlan)
  const done = ok(await confirm(confirmArgs(g, plan, manual)), isConfirmed)
  return { plan, done }
}

async function expectZeroSum(groupId: string) {
  const n = await nets(groupId)
  expect([...n.values()].reduce((a, b) => a + b, 0n)).toBe(0n)
  return n
}

const isNets = arrayOf(obj({ member_id: str, net_minor: str }))
const isSnap = obj({
  group: obj({ default_currency: str }),
  balances: isNets,
  expenses: arrayOf(
    obj({
      id: str,
      amount_minor: str,
      currency: str,
      group_amount_minor: str,
      stored_group_amount_minor: str,
      fx_quote_ccy: str,
      fx_epoch: num,
    }),
  ),
  splits: arrayOf(
    obj({
      expense_id: str,
      member_id: str,
      share_minor: str,
      owed_minor: str,
      stored_owed_minor: str,
    }),
  ),
  settlements: arrayOf(
    obj({
      id: str,
      amount_minor: str,
      group_amount_minor: str,
      stored_group_amount_minor: str,
    }),
  ),
  rebases: arrayOf(
    obj({
      epoch: num,
      from_currency: str,
      to_currency: str,
      rate: str,
      rate_source: str,
      created_by: nullable(str),
      balances: arrayOf(isBalance),
    }),
  ),
  capabilities: recordOf(unknownValue),
})
type Snap = Infer<typeof isSnap>

async function snap(g: Group, who = owner): Promise<Snap> {
  return ok(await readSnapshot(who, g.id), isSnap)
}

/** Every expense's effective splits sum to its effective total. */
function expectSplitsSum(s: Snap) {
  for (const e of s.expenses) {
    const sum = s.splits
      .filter((x) => x.expense_id === e.id)
      .reduce((a, x) => a + BigInt(x.owed_minor), 0n)
    expect(sum).toBe(BigInt(e.group_amount_minor))
  }
}

// -------------------------------------------------------- BigInt reference

const pow10 = (n: number) => 10n ** BigInt(n)

function halfEven(n: bigint, d: bigint): bigint {
  const q = n / d
  const r = n - q * d
  if (2n * r > d || (2n * r === d && q % 2n === 1n)) return q + 1n
  return q
}

/** amount (minor, currency of epoch e) through rates r[e+1..k] (×10^12). */
function composeRef(
  amount: bigint,
  rates: bigint[],
  e: number,
  k: number,
  muE: number,
  muK: number,
): bigint {
  let num = amount * pow10(Math.max(muK - muE, 0))
  let den = pow10(Math.max(muE - muK, 0))
  for (let i = e; i < k; i++) {
    num *= rates[i]!
    den *= pow10(12)
  }
  return halfEven(num, den)
}

/** An integer rate × 10^12 as its exact decimal text. */
function rateText(r: bigint): string {
  const t = r.toString().padStart(13, '0')
  return `${t.slice(0, -12)}.${t.slice(-12)}`
}

const cumNum = (rates: bigint[], upTo: number) =>
  rates.slice(0, upTo).reduce((a, r) => a * r, 1n)

async function sqlCompose(
  amount: bigint,
  rates: bigint[],
  e: number,
  k: number,
  muE: number,
  muK: number,
): Promise<bigint> {
  const { rows: r } = await pool.query<{ v: string }>(
    `select public.ledger_compose($1::numeric, $2::numeric, $3, $4::numeric,
                                  $5, $6, $7)::text as v`,
    [
      amount.toString(),
      cumNum(rates, e).toString(),
      e,
      cumNum(rates, k).toString(),
      k,
      muE,
      muK,
    ],
  )
  return BigInt(r[0]!.v)
}

/** The backend running `fragment`, once it waits on an advisory lock. */
async function blockedOn(fragment: string, ms = 5_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const { rows: r } = await pool.query<{ pid: number }>(
      `select pid from pg_stat_activity
        where pid <> pg_backend_pid() and state = 'active'
          and position($1 in query) > 0`,
      [fragment],
    )
    for (const p of r) if (await waitsOnAdvisoryLock(p.pid, 200)) return true
    await new Promise((res) => setTimeout(res, 50))
  }
  return false
}

// ------------------------------------------------------------------ setup

beforeAll(async () => {
  category = await otherCategory()
  bob = await permanentUser()
})
beforeEach(clearCache)
afterAll(clearCache)

// =========================================================== differentials

describe('composition math', () => {
  it('ledger_round_half_even is money.round_half_even', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.bigInt({ min: 0n, max: 10n ** 60n }),
        fc.bigInt({ min: 1n, max: 10n ** 30n }),
        async (n, d) => {
          const { rows: r } = await pool.query<{ a: string; b: string }>(
            `select public.ledger_round_half_even($1::numeric, $2::numeric)::text as a,
                    money.round_half_even($1::numeric, $2::numeric)::text as b`,
            [n.toString(), d.toString()],
          )
          expect(r[0]!.a).toBe(r[0]!.b)
          expect(BigInt(r[0]!.a)).toBe(halfEven(n, d))
        },
      ),
      { numRuns: 200 },
    )
    // Exact ties both ways.
    for (const [n, d, want] of [
      [5n, 2n, 2n],
      [7n, 2n, 4n],
      [0n, 3n, 0n],
      [10n ** 200n + 5n, 10n, 10n ** 199n],
    ] as const) {
      const { rows: r } = await pool.query<{ v: string }>(
        `select public.ledger_round_half_even($1::numeric, $2::numeric)::text as v`,
        [n.toString(), d.toString()],
      )
      expect(BigInt(r[0]!.v)).toBe(want)
    }
  })

  it('ledger_compose is the exact fraction, rounded once (up to 10 epochs)', async () => {
    const mu = fc.constantFrom(0, 2, 3)
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 10 }).chain((k) =>
          fc.tuple(
            fc.constant(k),
            fc.array(fc.bigInt({ min: 1n, max: 10n ** 21n }), {
              minLength: k,
              maxLength: k,
            }),
            fc.integer({ min: 0, max: k - 1 }),
            fc.bigInt({ min: 0n, max: MAX_TX }),
            mu,
            mu,
          ),
        ),
        async ([k, rates, e, amount, muE, muK]) => {
          expect(await sqlCompose(amount, rates, e, k, muE, muK)).toBe(
            composeRef(amount, rates, e, k, muE, muK),
          )
        },
      ),
      { numRuns: 300 },
    )
  })

  it('extremes: max amount, extreme rates, 0→3 and 3→0 decimals over 10 epochs', async () => {
    const top = 10n ** 21n // rate 1e9
    const bottom = 1n // rate 1e-12
    const cases: [bigint[], number, number][] = [
      [Array(10).fill(top), 0, 3],
      [Array(10).fill(bottom), 3, 0],
      [Array(10).fill(10n ** 12n), 0, 3], // JPY → … → KWD at rate 1
      [Array(10).fill(10n ** 12n), 3, 0], // KWD → … → JPY at rate 1
      [[top, bottom, top, bottom, top, bottom, top, bottom, top, bottom], 3, 0],
      [[3n, 7n * 10n ** 20n, 999999999999n, 10n ** 12n + 1n], 2, 3],
    ]
    for (const [rates, muE, muK] of cases) {
      for (const amount of [0n, 1n, 5n, MAX_TX]) {
        for (let e = 0; e < rates.length; e++) {
          expect(
            await sqlCompose(amount, rates, e, rates.length, muE, muK),
          ).toBe(composeRef(amount, rates, e, rates.length, muE, muK))
        }
      }
    }
  })

  it('composed splits are money.allocate over the stored owed amounts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 5000 }), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.bigInt({ min: 1n, max: 10n ** 21n }),
        fc.nat(5),
        async (weights, rate, payerIndex) => {
          if (!weights.some((w) => w > 0)) weights[0] = 1
          const client = await pool.connect()
          try {
            await client.query('begin')
            // A throwaway group inside a rolled-back transaction.
            const u = randomUUID()
            await client.query(
              `insert into auth.users (id, aud, role) values ($1, 'authenticated', 'authenticated')`,
              [u],
            )
            const { rows: gr } = await client.query<{ id: string }>(
              `insert into public.groups (name, default_currency, owner_id, currency_epoch)
               values ('t', 'EUR', $1, 1) returning id`,
              [u],
            )
            const gid = gr[0]!.id
            const ids: string[] = []
            for (let i = 0; i < weights.length; i++) {
              const { rows: m } = await client.query<{ id: string }>(
                `insert into public.members (group_id, display_name, avatar_color, sort_order)
                 values ($1, $2, '#000000', $3) returning id`,
                [gid, `m${i}`, i],
              )
              ids.push(m[0]!.id)
            }
            const total = weights.reduce((a, w) => a + w, 0)
            const payer = ids[payerIndex % ids.length]!
            const { rows: ex } = await client.query<{ id: string }>(
              `insert into public.expenses
                 (group_id, payer_member_id, description, category_id,
                  occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy,
                  fx_epoch, fx_source, group_amount_minor, split_type)
               values ($1, $2, 'x', $3, current_date, $4, 'USD', 1, 'USD', 0,
                       'market', $4, 'exact') returning id`,
              [gid, payer, category, total],
            )
            for (let i = 0; i < ids.length; i++) {
              await client.query(
                `insert into public.expense_splits
                   (expense_id, group_id, member_id, share_minor, owed_minor)
                 values ($1, $2, $3, $4, $4)`,
                [ex[0]!.id, gid, ids[i], weights[i]],
              )
            }
            await client.query(
              `insert into public.currency_rebases
                 (group_id, epoch, from_currency, to_currency, from_minor_units,
                  to_minor_units, rate, rate_source, stale_at_rebase, cum_num,
                  revision_before, balances)
               values ($1, 1, 'USD', 'EUR', 2, 2, trim_scale($3::numeric),
                       'manual', false, $2::numeric, 0, '[]')`,
              [gid, rate.toString(), rateText(rate)],
            )
            const { rows: got } = await client.query<{
              kind: string
              member_id: string
              amount_minor: string
            }>(
              `select kind, member_id, amount_minor::text
                 from public.ledger_effective_rows($1)`,
              [gid],
            )
            const effTotal = BigInt(
              got.find((x) => x.kind === 'expense')!.amount_minor,
            )
            expect(effTotal).toBe(composeRef(BigInt(total), [rate], 0, 1, 2, 2))
            const { rows: want } = await client.query<{
              id: string
              amount_minor: string
            }>(
              `select id, amount_minor::text from money.allocate($1::bigint,
                 (select array_agg(row(m.id::text, w.w, m.sort_order)::money.allocation_part
                                   order by m.sort_order)
                    from unnest($2::uuid[], $3::bigint[]) w(id, w)
                    join public.members m on m.id = w.id), $4)`,
              [effTotal.toString(), ids, weights, payer],
            )
            const split = new Map(
              got
                .filter((x) => x.kind === 'split')
                .map((x) => [x.member_id, x.amount_minor]),
            )
            for (const w of want) expect(split.get(w.id)).toBe(w.amount_minor)
          } finally {
            await client.query('rollback')
            client.release()
          }
        },
      ),
      { numRuns: 60, endOnFailure: true },
    )
  })
})

// ================================================ epoch 0: no regression

describe('before any rebase, every balance reader agrees with the stored rows', () => {
  it('group_balances, snapshot, list, settle cap, delete/remove checks, deletion plan', async () => {
    const guest = await anonymousUser()
    const fx = await seededGroup(guest, 'grp_apt_4b')
    // The pre-#20 formula, straight from the stored columns.
    const { rows: stored } = await pool.query<{
      member_id: string
      net: string
    }>(
      `select m.id as member_id,
              (coalesce((select sum(e.group_amount_minor) from public.expenses e
                          where e.payer_member_id = m.id), 0)
               - coalesce((select sum(s.owed_minor) from public.expense_splits s
                            where s.member_id = m.id), 0)
               + coalesce((select sum(t.group_amount_minor) from public.settlements t
                            where t.from_member = m.id), 0)
               - coalesce((select sum(t.group_amount_minor) from public.settlements t
                            where t.to_member = m.id), 0))::text as net
         from public.members m where m.group_id = $1`,
      [fx.groupId],
    )
    const want = new Map(stored.map((r) => [r.member_id, BigInt(r.net)]))
    expect(await nets(fx.groupId)).toEqual(want)

    const s = ok(await readSnapshot(guest, fx.groupId), isSnap)
    expect(
      new Map(s.balances.map((b) => [b.member_id, BigInt(b.net_minor)])),
    ).toEqual(want)
    for (const e of s.expenses) {
      expect(e.group_amount_minor).toBe(e.stored_group_amount_minor)
      expect(e.fx_epoch).toBe(0)
    }
    for (const x of s.splits) expect(x.owed_minor).toBe(x.stored_owed_minor)
    for (const t of s.settlements) {
      expect(t.group_amount_minor).toBe(t.stored_group_amount_minor)
    }

    const list = ok(
      await rpc(guest, 'get_group_list', {}),
      arrayOf(obj({ group: obj({ id: str }), balances: isNets })),
    )
    expect(list.find((x) => x.group.id === fx.groupId)!.balances).toEqual(
      s.balances,
    )

    // The settle cap: min(|payer net|, recipient net) from the same nets.
    const debtor = [...want].find(([, n]) => n < 0n)!
    const creditor = [...want].find(([, n]) => n > 0n)!
    const cap = [-debtor[1], creditor[1]].reduce((a, b) => (a < b ? a : b))
    const over = await rpc(guest, 'record_settlement', {
      p_group_id: fx.groupId,
      p_request_id: randomUUID(),
      p_from_member: debtor[0],
      p_to_member: creditor[0],
      p_amount_minor: (cap + 1n).toString(),
      p_currency: fx.currency,
      p_occurred_on: today(),
    })
    expect(over.body).toMatchObject({
      message: 'AMOUNT_EXCEEDS_BALANCE',
      details: cap.toString(),
    })

    // delete_group and remove_member read the same nets.
    const notSettled = await rpc(guest, 'delete_group', {
      p_group_id: fx.groupId,
      p_request_id: randomUUID(),
      p_expected_revision: (
        await pool.query<{ r: string }>(
          'select ledger_revision::text as r from public.groups where id = $1',
          [fx.groupId],
        )
      ).rows[0]!.r,
    })
    expectError(notSettled, '22023', 'GROUP_NOT_SETTLED')
    const someone = fx.members.find(
      (m) => m.id !== fx.me.id && (want.get(m.id) ?? 0n) !== 0n,
    )!
    const removed = await rpc(guest, 'remove_member', {
      p_group_id: fx.groupId,
      p_request_id: randomUUID(),
      p_member_id: someone.id,
    })
    expect(removed.body).toMatchObject({
      message: 'BALANCE_NOT_ZERO',
      details: want.get(someone.id)!.toString(),
    })

    // The account-deletion plan (permanent accounts only) reads them too.
    const g = await group('USD')
    await spend(g, '900', 'USD')
    const plan = ok(
      await rpc(owner, 'account_deletion_preview', {}),
      isDeletionPlan,
    )
    expect(plan.groups.find((x) => x.group_id === g.id)!.unsettled).toBe(true)
    ok(await pay(g, g.b, g.me, '300', 'USD'))
    ok(await pay(g, g.c, g.me, '300', 'USD'))
    const settled = ok(
      await rpc(owner, 'account_deletion_preview', {}),
      isDeletionPlan,
    )
    expect(settled.groups.find((x) => x.group_id === g.id)!.unsettled).toBe(
      false,
    )
  })
})

// =============================================================== the flow

describe('preview and confirm', () => {
  it('one snapshot rate, every member old → new, then the group moves', async () => {
    const g = await group('USD')
    const sid = await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD') // 300 each; me +600, B −300, C −300
    const plan = ok(await preview(g, 'EUR'), isPlan)
    expect(plan).toMatchObject({
      epoch: 1,
      rebases_left: 9,
      from_currency: 'USD',
      to_currency: 'EUR',
      rate: '0.8',
      rate_source: 'market',
      snapshot_id: sid,
      stale: false,
      reopened: [],
    })
    expect(plan.balances).toEqual([
      {
        member_id: g.me,
        old_net_minor: '600',
        new_net_minor: '480',
        reopened: false,
      },
      {
        member_id: g.b,
        old_net_minor: '-300',
        new_net_minor: '-240',
        reopened: false,
      },
      {
        member_id: g.c,
        old_net_minor: '-300',
        new_net_minor: '-240',
        reopened: false,
      },
    ])
    // A preview writes nothing.
    expect((await snap(g)).group.default_currency).toBe('USD')

    const done = ok(await confirm(confirmArgs(g, plan)), isConfirmed)
    expect(done).toMatchObject({ replayed: false, epoch: 1, rate: '0.8' })
    expect(BigInt(done.ledger_revision)).toBe(BigInt(plan.ledger_revision) + 1n)
    const s = await snap(g)
    expect(s.group.default_currency).toBe('EUR')
    expect(s.capabilities.currency_rebase).toBe(true)
    expect(s.expenses[0]).toMatchObject({
      group_amount_minor: '720',
      stored_group_amount_minor: '900',
      fx_quote_ccy: 'USD',
      fx_epoch: 0,
    })
    expectSplitsSum(s)
    expect(await nets(g.id)).toEqual(
      new Map([
        [g.me, 480n],
        [g.b, -240n],
        [g.c, -240n],
      ]),
    )
    // The stored row is untouched.
    const { rows: r } = await pool.query(
      'select group_amount_minor::text as a, fx_epoch from public.expenses where group_id = $1',
      [g.id],
    )
    expect(r[0]).toEqual({ a: '900', fx_epoch: 0 })
  })

  it('a replay returns the stored result; another payload under the key conflicts', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    const args = confirmArgs(g, plan)
    const first = ok(await confirm(args), isConfirmed)
    const again = ok(await confirm(args), isConfirmed)
    expect(again).toEqual({ ...first, replayed: true })
    expectError(
      await confirm({ ...args, p_currency: 'GBP' }),
      '23505',
      'IDEMPOTENCY_CONFLICT',
    )
  })

  it('the audit list is visible to members, and only the owner rebases', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD')
    expectError(await preview(g, 'EUR', undefined, bob), '42501', 'NOT_OWNER')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    expectError(await confirm(confirmArgs(g, plan), bob), '42501', 'NOT_OWNER')
    const stranger = await permanentUser()
    expectError(
      await preview(g, 'EUR', undefined, stranger),
      '42501',
      'NOT_A_MEMBER',
    )
    ok(await confirm(confirmArgs(g, plan)))

    const seen = await rows(
      bob,
      `currency_rebases?select=to_currency,rate_source&group_id=eq.${g.id}`,
      obj({ to_currency: str, rate_source: str }),
    )
    expect(seen).toEqual([{ to_currency: 'EUR', rate_source: 'market' }])
    expect(
      await rows(stranger, `currency_rebases?select=id&group_id=eq.${g.id}`),
    ).toEqual([])
    const s = await snap(g, bob)
    expect(s.rebases).toHaveLength(1)
    expect(s.rebases[0]).toMatchObject({
      epoch: 1,
      from_currency: 'USD',
      to_currency: 'EUR',
      rate: '0.8',
      rate_source: 'market',
      created_by: owner.id,
    })
    // No API write on the audit list.
    const del = await pool.query(
      `select has_table_privilege('authenticated', 'public.currency_rebases', 'DELETE') as d`,
    )
    expect(del.rows[0]).toEqual({ d: false })
  })

  it('refusals: same currency, no transactions, no rate, argument shape', async () => {
    const g = await group('USD')
    expectError(await preview(g, 'EUR'), '22023', 'REBASE_NOT_NEEDED')
    await spend(g, '900', 'USD')
    expectError(await preview(g, 'USD'), '22023', 'SAME_CURRENCY')
    expectError(await preview(g, 'EUR'), '22023', 'FX_RATE_REQUIRED')
    expectError(await preview(g, 'XXX'), '22023', 'UNSUPPORTED_CURRENCY')
    expectError(await preview(g, 'EUR', '.5'), '22023', 'MANUAL_RATE_INVALID')
    const base = {
      p_group_id: g.id,
      p_request_id: randomUUID(),
      p_currency: 'EUR',
      p_expected_revision: '1',
    }
    // Exactly one of snapshot / manual rate.
    expectError(await confirm(base), '22023', 'REBASE_RATE_INVALID')
    expectError(
      await confirm({ ...base, p_snapshot_id: 1, p_manual_rate: '0.8' }),
      '22023',
      'REBASE_RATE_INVALID',
    )
    expectError(
      await confirm({ ...base, p_expected_revision: '01', p_manual_rate: '1' }),
      '22023',
      'REVISION_INVALID',
    )
  })

  it('manual rate only without a fresh pair; a stale market rate is flagged', async () => {
    const g = await group('USD')
    await spend(g, '900', 'USD')
    // No pair at all: manual allowed.
    const manual = ok(await preview(g, 'EUR', '0.75'), isPlan)
    expect(manual).toMatchObject({
      rate: '0.75',
      rate_source: 'manual',
      snapshot_id: null,
      stale: false,
    })
    // A stale pair: market (flagged) or manual.
    await fxSnapshot(40 * HOUR, RATES)
    expect(ok(await preview(g, 'EUR'), isPlan)).toMatchObject({
      rate: '0.8',
      rate_source: 'market',
      stale: true,
    })
    const { done } = await rebase(g, 'EUR', '0.750')
    expect(done).toMatchObject({ rate: '0.75', rate_source: 'manual' })
    const s = await snap(g)
    expect(s.rebases[0]).toMatchObject({ rate_source: 'manual', rate: '0.75' })
    // A fresh pair: manual refused.
    await fxSnapshot(HOUR, RATES)
    expectError(
      await preview(g, 'GBP', '0.6'),
      '22023',
      'MANUAL_RATE_NOT_ALLOWED',
    )
  })

  it('at most 10 rebases; the group stays zero-sum after every one', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '1001', 'USD')
    ok(await pay(g, g.b, g.me, '100', 'USD'))
    const path = [
      'EUR',
      'JPY',
      'KWD',
      'GBP',
      'USD',
      'JPY',
      'EUR',
      'KWD',
      'USD',
      'GBP',
    ]
    for (const [i, ccy] of path.entries()) {
      // A transaction in every epoch.
      await spend(g, '777', ccy === 'JPY' ? 'USD' : 'JPY')
      const { done } = await rebase(g, ccy)
      expect(done.epoch).toBe(i + 1)
      expect(done.rebases_left).toBe(9 - i)
      await expectZeroSum(g.id)
      expectSplitsSum(await snap(g))
    }
    await spend(g, '5', 'USD')
    expectError(await preview(g, 'EUR'), 'P0001', 'REBASE_LIMIT')
    expect((await snap(g)).rebases).toHaveLength(10)
  })
})

// ============================================== rows across epochs

describe('read-time composition', () => {
  it('transactions between rebases: each row composes only the later rates', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    const e0 = await spend(g, '1000', 'USD') // epoch 0, USD
    await rebase(g, 'EUR') // 1 USD = 0.8 EUR
    const e1 = await spend(g, '1000', 'EUR') // epoch 1, EUR
    const t1 = ok(await pay(g, g.b, g.me, '100', 'GBP'), isSettled)
    await rebase(g, 'JPY') // 1 EUR = 187.5 JPY
    const s = await snap(g)
    const ex = new Map(s.expenses.map((e) => [e.id, e]))
    // USD 10.00 → 8.00 EUR → 1500 JPY; EUR 10.00 → 1875 JPY.
    expect(ex.get(e0.expense_id)!.group_amount_minor).toBe(
      composeRef(
        1000n,
        [8n * 10n ** 11n, 1875n * 10n ** 11n],
        0,
        2,
        2,
        0,
      ).toString(),
    )
    expect(ex.get(e0.expense_id)!.group_amount_minor).toBe('1500')
    expect(ex.get(e1.expense_id)!.group_amount_minor).toBe('1875')
    // GBP 1.00 at epoch 1: stored 1.60 EUR (1 GBP = 1.6 EUR) → 300 JPY.
    const t = s.settlements.find((x) => x.id === t1.settlement_id)!
    expect(t).toMatchObject({
      stored_group_amount_minor: '160',
      group_amount_minor: '300',
    })
    expectSplitsSum(s)
    const n = await expectZeroSum(g.id)
    // C owes 499 + 624 ¥ (no leftover unit: B comes first in sort order).
    expect(n.get(g.c)).toBe(-1123n)

    // The settle cap reads the composed nets, in the current currency.
    const over = await pay(g, g.c, g.me, '1124', 'JPY')
    expect(over.body).toMatchObject({
      message: 'AMOUNT_EXCEEDS_BALANCE',
      details: '1123',
    })
  })

  it('original currency = new currency: exact amounts and shares (expenses and settlements)', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    const e = await spend(g, '1001', 'EUR') // 1001 EUR-cents → USD at 1.25
    const t = ok(await pay(g, g.b, g.me, '99', 'EUR'), isSettled)
    await rebase(g, 'EUR')
    const s = await snap(g)
    expect(s.expenses.find((x) => x.id === e.expense_id)).toMatchObject({
      amount_minor: '1001',
      group_amount_minor: '1001',
      fx_epoch: 0,
    })
    for (const x of s.splits.filter((x) => x.expense_id === e.expense_id)) {
      expect(x.owed_minor).toBe(x.share_minor)
    }
    expect(s.settlements.find((x) => x.id === t.settlement_id)).toMatchObject({
      amount_minor: '99',
      group_amount_minor: '99',
    })
    await expectZeroSum(g.id)
  })

  it('accumulated rounding reopens a settled balance: warned, then allowed', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '100', 'USD') // owed: me 34, B 33, C 33
    ok(await pay(g, g.c, g.me, '33', 'USD')) // C settled
    expect((await nets(g.id)).get(g.c)).toBe(0n)
    const plan = ok(await preview(g, 'JPY'), isPlan)
    // 100 ¢ → 150 ¥, allocated 51/50/49; C's 33 ¢ → 49.5 → 50 ¥.
    expect(plan.reopened).toEqual([g.c])
    expect(plan.balances.find((b) => b.member_id === g.c)).toEqual({
      member_id: g.c,
      old_net_minor: '0',
      new_net_minor: '1',
      reopened: true,
    })
    const done = ok(await confirm(confirmArgs(g, plan)), isConfirmed)
    expect(done.reopened).toEqual([g.c])
    expect((await nets(g.id)).get(g.c)).toBe(1n)
    await expectZeroSum(g.id)
    expect((await snap(g, bob)).rebases[0]!.balances).toEqual(plan.balances)
  })

  it('zero-conversion rows are kept: composed to 0, still listed, still zero-sum', async () => {
    const g = await group('KWD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '3000', 'KWD')
    const e = await spend(g, '1', 'KWD') // 1 fils
    const t = ok(await pay(g, g.b, g.me, '1', 'KWD'), isSettled)
    await rebase(g, 'JPY') // 1 KWD = 500 JPY: 1 fils = 0.5 ¥ → 0
    const s = await snap(g)
    expect(s.expenses.find((x) => x.id === e.expense_id)).toMatchObject({
      stored_group_amount_minor: '1',
      group_amount_minor: '0',
    })
    for (const x of s.splits.filter((x) => x.expense_id === e.expense_id)) {
      expect(x.owed_minor).toBe('0')
    }
    expect(s.settlements.find((x) => x.id === t.settlement_id)).toMatchObject({
      group_amount_minor: '0',
    })
    expectSplitsSum(s)
    await expectZeroSum(g.id)
  })

  it('a rebase that would put a row above the transaction bound is refused', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '999999999999999', 'USD')
    expectError(await preview(g, 'JPY'), '22023', 'REBASE_AMOUNT_OUT_OF_RANGE')
    expect((await snap(g)).rebases).toEqual([])
  })

  it('offsetting settlements: nets stay 0 but a gross column would pass bigint', async () => {
    // A converted row is capped at the transaction bound (~1e15), so a
    // gross column needs at least 9,224 rows to pass bigint, and keeping
    // the net at 0 doubles that: no currency choice makes this smaller.
    // 9,300 each way of 9.9e14 cents is 9.207e18 gross (inside bigint);
    // at 1.01 each row is 9.999e14 (inside the bound) and the gross
    // 9.299e18 (past bigint, which group_balances could no longer read).
    const g = await group('USD')
    await fxSnapshot(HOUR, { ...RATES, CHF: '1.01' })
    await pool.query(
      `insert into public.settlements
         (group_id, from_member, to_member, amount_minor, currency, fx_rate,
          fx_quote_ccy, fx_source, group_amount_minor, occurred_on)
       select $1, case when i % 2 = 0 then $2 else $3 end::uuid,
              case when i % 2 = 0 then $3 else $2 end::uuid,
              990000000000000, 'USD', 1, 'USD', 'manual', 990000000000000,
              current_date
         from generate_series(1, 18600) i`,
      [g.id, g.me, g.b],
    )
    // The preview as the owner, in SQL the way PostgREST runs it, but on
    // a connection without the API's statement timeout: ~18.6k rows take
    // a few seconds on a loaded runner. Read-only, rolled back.
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: owner.id, role: 'authenticated' }),
      ])
      await client.query('set local role authenticated')
      await expect(
        client.query('select public.preview_currency_rebase($1, $2)', [
          g.id,
          'CHF',
        ]),
      ).rejects.toMatchObject({
        code: '22023',
        message: 'REBASE_AMOUNT_OUT_OF_RANGE',
      })
    } finally {
      await client.query('rollback')
      client.release()
    }
    const { rows } = await pool.query(
      'select count(*)::int as n from public.currency_rebases where group_id = $1',
      [g.id],
    )
    expect(rows[0].n).toBe(0)
  }, 60_000)
})

// ======================================================== stale previews

describe('stale previews', () => {
  it('a write after the preview: REBASE_PREVIEW_STALE (revision)', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    await spend(g, '300', 'USD', {}, bob)
    const res = await confirm(confirmArgs(g, plan))
    expect(res.body).toMatchObject({
      code: '22023',
      message: 'REBASE_PREVIEW_STALE',
      details: 'revision',
    })
    expect((await snap(g)).group.default_currency).toBe('USD')
  })

  it('a newer snapshot after the preview: REBASE_PREVIEW_STALE (rate)', async () => {
    const g = await group('USD')
    await fxSnapshot(2 * HOUR, RATES)
    await spend(g, '900', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    await fxSnapshot(HOUR, { ...RATES, EUR: '0.81' })
    const res = await confirm(confirmArgs(g, plan))
    expect(res.body).toMatchObject({
      message: 'REBASE_PREVIEW_STALE',
      details: 'rate',
    })
  })

  it('a newer rate that would refuse the plan: still REBASE_PREVIEW_STALE (rate)', async () => {
    const g = await group('USD')
    await fxSnapshot(2 * HOUR, RATES)
    await spend(g, '999999999999999', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    // At 1.5 the expense would pass the transaction bound in EUR.
    await fxSnapshot(HOUR, { ...RATES, EUR: '1.5' })
    expectError(await preview(g, 'EUR'), '22023', 'REBASE_AMOUNT_OUT_OF_RANGE')
    expect((await confirm(confirmArgs(g, plan))).body).toMatchObject({
      message: 'REBASE_PREVIEW_STALE',
      details: 'rate',
    })
  })

  it('a market pair gone since the preview: REBASE_PREVIEW_STALE (rate)', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    await pool.query(`delete from public.fx_snapshot_rates where quote = 'EUR'`)
    expectError(await preview(g, 'EUR'), '22023', 'FX_RATE_REQUIRED')
    expect((await confirm(confirmArgs(g, plan))).body).toMatchObject({
      message: 'REBASE_PREVIEW_STALE',
      details: 'rate',
    })
  })

  it('a write held open while the owner confirms: the confirm waits, then is stale', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    const tx = await userTransaction(bob)
    try {
      await tx.save({
        p_group_id: g.id,
        p_request_id: randomUUID(),
        p_amount_minor: '300',
        p_currency: 'USD',
        p_payer_member_id: g.b,
        p_participant_ids: [g.me, g.b],
        p_occurred_on: today(),
        p_category_id: category,
        p_description: 'Racing',
      })
      const confirming = confirm(confirmArgs(g, plan))
      expect(await blockedOn('rebase_group_currency')).toBe(true)
      await tx.done('commit')
      const res = await confirming
      expect(res.body).toMatchObject({
        message: 'REBASE_PREVIEW_STALE',
        details: 'revision',
      })
    } catch (e) {
      await tx.done('rollback').catch(() => undefined)
      throw e
    }
  })

  it('a rebase held open while a member saves: the save lands in the new epoch', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    await spend(g, '900', 'USD')
    const plan = ok(await preview(g, 'EUR'), isPlan)
    const tx = await userTransaction(owner)
    let committed = false
    try {
      await tx.query(
        `select public.rebase_group_currency($1, $2, $3, $4, $5, null)`,
        [g.id, randomUUID(), 'EUR', plan.ledger_revision, plan.snapshot_id],
      )
      const saving = spend(g, '1000', 'USD', {}, bob)
      expect(await blockedOn('save_expense')).toBe(true)
      await tx.done('commit')
      committed = true
      const saved = await saving
      // Saved after the rebase: USD is foreign now, at 0.8 EUR.
      expect(saved).toMatchObject({ group_amount_minor: '800', fx_rate: '0.8' })
      const { rows: r } = await pool.query(
        'select fx_epoch, fx_quote_ccy from public.expenses where id = $1',
        [saved.expense_id],
      )
      expect(r[0]).toEqual({ fx_epoch: 1, fx_quote_ccy: 'EUR' })
      await expectZeroSum(g.id)
    } finally {
      if (!committed) await tx.done('rollback').catch(() => undefined)
    }
  })
})

// ================================================ edits after a rebase

describe('editing a row saved before a rebase', () => {
  async function edit(
    g: Group,
    id: string,
    version: number,
    over: Record<string, unknown>,
  ) {
    return rpc(owner, 'update_expense', {
      p_group_id: g.id,
      p_expense_id: id,
      p_expected_version: version,
      p_request_id: randomUUID(),
      p_amount_minor: '1000',
      p_currency: 'EUR',
      p_payer_member_id: g.me,
      p_participant_ids: [g.me, g.b, g.c],
      p_occurred_on: today(),
      p_category_id: category,
      p_description: 'Dinner',
      p_split_type: 'equal',
      ...over,
    })
  }

  async function row(id: string) {
    const { rows: r } = await pool.query(
      `select fx_rate::text as rate, fx_quote_ccy as quote, fx_epoch as epoch,
              fx_source as source, group_amount_minor::text as g
         from public.expenses where id = $1`,
      [id],
    )
    return r[0]
  }

  it('unchanged foreign currency: kept rate, quote and epoch; composed on read', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    const e = await spend(g, '1000', 'EUR') // 1 EUR = 1.25 USD → 1250
    await rebase(g, 'GBP') // 1 USD = 0.5 GBP
    await fxSnapshot(0, { ...RATES, EUR: '0.9' }) // the market moved
    const renamed = ok(
      await edit(g, e.expense_id, 1, { p_description: 'Renamed' }),
      isSaved,
    )
    expect(renamed).toMatchObject({
      fx_rate: '1.25',
      fx_quote_ccy: 'USD',
      fx_epoch: 0,
      group_amount_minor: '1250',
      effective_group_amount_minor: '625',
    })
    expect(await row(e.expense_id)).toEqual({
      rate: '1.25',
      quote: 'USD',
      epoch: 0,
      source: 'market',
      g: '1250',
    })
    // A new amount: converted at the kept rate into USD, then composed.
    const bigger = ok(
      await edit(g, e.expense_id, 2, { p_amount_minor: '2000' }),
      isSaved,
    )
    expect(bigger).toMatchObject({
      group_amount_minor: '2500',
      effective_group_amount_minor: '1250',
      fx_epoch: 0,
    })
    const s = await snap(g)
    expect(
      s.expenses.find((x) => x.id === e.expense_id)!.group_amount_minor,
    ).toBe('1250')
    expectSplitsSum(s)
    await expectZeroSum(g.id)
  })

  it('a manual rate or another currency: resolved afresh in the current epoch', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    const e = await spend(g, '1000', 'EUR')
    await rebase(g, 'GBP')
    const manual = ok(
      await edit(g, e.expense_id, 1, { p_manual_rate: '0.85' }),
      isSaved,
    )
    expect(manual).toMatchObject({
      fx_rate: '0.85',
      fx_quote_ccy: 'GBP',
      fx_epoch: 1,
      group_amount_minor: '850',
      effective_group_amount_minor: '850',
    })
    const identity = ok(
      await edit(g, e.expense_id, 2, { p_currency: 'GBP' }),
      isSaved,
    )
    expect(identity).toMatchObject({
      fx_rate: '1',
      fx_quote_ccy: 'GBP',
      fx_epoch: 1,
      group_amount_minor: '1000',
    })
    expectError(
      await edit(g, e.expense_id, 3, { p_currency: 'GBP', p_manual_rate: '2' }),
      '22023',
      'FX_RATE_NOT_ALLOWED',
    )
    await expectZeroSum(g.id)
  })

  it('the old group currency stays at its epoch; the new one is the identity', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    const usd = await spend(g, '1000', 'USD')
    const gbp = await spend(g, '1000', 'GBP')
    await rebase(g, 'GBP')
    const kept = ok(
      await edit(g, usd.expense_id, 1, {
        p_currency: 'USD',
        p_amount_minor: '1001',
      }),
      isSaved,
    )
    expect(kept).toMatchObject({
      fx_rate: '1',
      fx_quote_ccy: 'USD',
      fx_epoch: 0,
      group_amount_minor: '1001',
      effective_group_amount_minor: '500', // 500.5 → even
    })
    const ident = ok(
      await edit(g, gbp.expense_id, 1, {
        p_currency: 'GBP',
        p_amount_minor: '999',
      }),
      isSaved,
    )
    expect(ident).toMatchObject({
      fx_rate: '1',
      fx_epoch: 1,
      group_amount_minor: '999',
    })
    await expectZeroSum(g.id)
  })

  it('after a nonreciprocal round trip (USD→GBP→USD): composed, and its debts are the stored ones re-allocated (#173)', async () => {
    const g = await group('USD')
    await fxSnapshot(HOUR, RATES)
    const e = await spend(g, '1000', 'EUR') // 1.25 → 1250
    await rebase(g, 'GBP') // 0.5
    await fxSnapshot(0, { ...RATES, GBP: '0.4' })
    await rebase(g, 'USD') // 2.5: the round trip composes 1.25, not 1
    const renamed = ok(
      await edit(g, e.expense_id, 1, { p_description: 'Renamed' }),
      isSavedWithShares,
    )
    // Same codes, not the same epoch: never a direct 1250.
    expect(renamed).toMatchObject({
      fx_rate: '1.25',
      fx_quote_ccy: 'USD',
      fx_epoch: 0,
      group_amount_minor: '1250',
      effective_group_amount_minor: '1562', // 1562.5 → even
    })
    // What the editor rebuilds its row from before the refresh: the
    // stored debts, re-allocated over the composed total, payer first.
    const order = [g.me, g.b, g.c]
    const want = allocate(
      1562n,
      renamed.shares.map((x) => ({
        id: x.member_id,
        order: order.indexOf(x.member_id),
        weight: BigInt(x.owed_minor),
      })),
      g.me,
    )
    const s = await snap(g)
    const got = s.splits.filter((x) => x.expense_id === e.expense_id)
    expect(got).toHaveLength(3)
    for (const x of got) {
      expect(BigInt(x.owed_minor)).toBe(want.get(x.member_id))
    }
    expectSplitsSum(s)
    await expectZeroSum(g.id)
  })

  describe('the reviewed epoch (#173, p_expected_epoch)', () => {
    const receipts = async (requestId: string) =>
      Number(
        (
          await pool.query(
            'select count(*)::int as n from public.ledger_receipts where request_id = $1',
            [requestId],
          )
        ).rows[0]!.n,
      )
    const version = async (id: string) =>
      (
        await pool.query('select version from public.expenses where id = $1', [
          id,
        ])
      ).rows[0]!.version as number

    it('a rebase between the review and the write: refused under the lock, nothing written', async () => {
      const g = await group('USD')
      await fxSnapshot(HOUR, RATES)
      const e = await spend(g, '1000', 'EUR')
      const before = await row(e.expense_id)
      // The user reviewed at epoch 0 and typed EUR→USD 1.3; the rebase
      // commits while the edit waits on the group lock.
      const plan = ok(await preview(g, 'GBP'), isPlan)
      const tx = await userTransaction(owner)
      let committed = false
      const requestId = randomUUID()
      try {
        await tx.query(
          `select public.rebase_group_currency($1, $2, $3, $4, $5, null)`,
          [g.id, randomUUID(), 'GBP', plan.ledger_revision, plan.snapshot_id],
        )
        const editing = edit(g, e.expense_id, 1, {
          p_request_id: requestId,
          p_manual_rate: '1.3',
          p_expected_epoch: 0,
        })
        expect(await blockedOn('update_expense')).toBe(true)
        await tx.done('commit')
        committed = true
        const refused = await editing
        expectError(refused, 'PT409', 'GROUP_CURRENCY_CHANGED')
        expect(pgError(refused)).toMatchObject({ details: '1 GBP' })
      } finally {
        if (!committed) await tx.done('rollback').catch(() => undefined)
      }
      // Never read as EUR→GBP 1.3: the row, its version and the receipts
      // are untouched.
      expect(await row(e.expense_id)).toEqual(before)
      expect(await version(e.expense_id)).toBe(1)
      expect(await receipts(requestId)).toBe(0)
      // Reviewed again at epoch 1: saved, and the result names the group's
      // currency and epoch.
      const saved = ok(
        await edit(g, e.expense_id, 1, {
          p_manual_rate: '0.9',
          p_expected_epoch: 1,
        }),
        isSavedAtEpoch,
      )
      expect(saved).toMatchObject({
        fx_rate: '0.9',
        fx_quote_ccy: 'GBP',
        fx_epoch: 1,
        group_currency: 'GBP',
        group_epoch: 1,
      })
      await expectZeroSum(g.id)
    })

    it('a committed write replays its receipt even after a rebase, with any epoch', async () => {
      const g = await group('USD')
      await fxSnapshot(HOUR, RATES)
      const e = await spend(g, '1000', 'EUR')
      const args = {
        p_request_id: randomUUID(),
        p_manual_rate: '1.3',
        p_expected_epoch: 0,
      }
      const first = ok(await edit(g, e.expense_id, 1, args), isSavedAtEpoch)
      expect(first).toMatchObject({ group_epoch: 0, group_currency: 'USD' })
      await rebase(g, 'GBP')
      // The same request (an unconfirmed retry), stale epoch or not.
      for (const over of [args, { ...args, p_expected_epoch: 1 }]) {
        expect(ok(await edit(g, e.expense_id, 1, over))).toMatchObject({
          ...first,
          replayed: true,
        })
      }
      expect(await version(e.expense_id)).toBe(2)
      expect(await receipts(args.p_request_id)).toBe(1)
    })

    it('an older client without the parameter: no check, as before', async () => {
      const g = await group('USD')
      await fxSnapshot(HOUR, RATES)
      const e = await spend(g, '1000', 'EUR')
      await rebase(g, 'GBP')
      const saved = ok(
        await edit(g, e.expense_id, 1, { p_manual_rate: '0.9' }),
        isSavedAtEpoch,
      )
      expect(saved).toMatchObject({
        fx_quote_ccy: 'GBP',
        fx_epoch: 1,
        group_currency: 'GBP',
        group_epoch: 1,
      })
      expectError(
        await edit(g, e.expense_id, 2, { p_expected_epoch: -1 }),
        '22023',
        'EPOCH_INVALID',
      )
    })
  })

  it('a kept-epoch edit that composes to 0 or past the bound is refused', async () => {
    const g = await group('KWD')
    await fxSnapshot(HOUR, RATES)
    const e = await spend(g, '3000', 'KWD')
    await rebase(g, 'JPY') // 1 KWD = 500 JPY
    // 1 fils, kept at epoch 0 in KWD: 0.5 ¥ → 0.
    expectError(
      await edit(g, e.expense_id, 1, {
        p_currency: 'KWD',
        p_amount_minor: '1',
      }),
      '22023',
      'AMOUNT_CONVERTS_TO_ZERO',
    )
    const g2 = await group('USD')
    const big = await spend(g2, '1000', 'EUR')
    await rebase(g2, 'JPY') // 1 USD = 150 JPY: ×1.5 in minor units
    // 7e14 EUR ¢ → 8.75e14 USD ¢ (fits) → 1.3125e15 ¥ (doesn't).
    expectError(
      await edit(g2, big.expense_id, 1, {
        p_currency: 'EUR',
        p_amount_minor: '700000000000000',
      }),
      '22023',
      'AMOUNT_OUT_OF_RANGE',
    )
  })
})
