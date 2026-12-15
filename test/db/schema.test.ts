// The ledger's own integrity, independent of any RPC: composite FKs, CHECKs
// and the deferred split-sum trigger. Each case runs as the table owner in
// a transaction that is rolled back.
import type pg from 'pg'
import { anonymousUser, seedGuest, type SeededGroup } from './api'
import { pool } from './pool'

type Ids = {
  group: string
  other: string
  payer: string
  member: string
  foreign: string
  expense: string
  customCategory: string
  food: string
}

let ids: Ids

beforeAll(async () => {
  const guest = await anonymousUser()
  const groups = (await seedGuest(guest)).body as SeededGroup[]
  const [group, other] = [groups[0].group_id, groups[1].group_id]
  const one = async (sql: string, params: unknown[]) =>
    (await pool.query(sql, params)).rows[0].id as string
  const member = (g: string, order: number) =>
    one(
      'select id from public.members where group_id = $1 and sort_order = $2',
      [g, order],
    )
  const { rows } = await pool.query(
    `insert into public.categories (group_id, name, icon)
     values ($1, 'Ski passes', 'mountain') returning id`,
    [other],
  )
  ids = {
    group,
    other,
    payer: await member(group, 0),
    member: await member(group, 1),
    foreign: await member(other, 0),
    expense: await one(
      'select id from public.expenses where group_id = $1 limit 1',
      [group],
    ),
    customCategory: rows[0].id,
    food: await one(
      "select id from public.categories where group_id is null and name = 'Food & Drink'",
      [],
    ),
  }
})

/** Runs `body` in a transaction, commits (firing deferred triggers), and
 * returns the error, if any. Commit only reaches the DB when the body
 * worked; then the test cleans up by deleting what it made. */
async function attempt(
  body: (c: pg.PoolClient) => Promise<void>,
  cleanup?: (c: pg.PoolClient) => Promise<void>,
): Promise<{ code?: string; message: string } | null> {
  const c = await pool.connect()
  try {
    await c.query('begin')
    await body(c)
    await c.query('commit')
    if (cleanup) await cleanup(c)
    return null
  } catch (e) {
    await c.query('rollback').catch(() => {})
    return e as { code?: string; message: string }
  } finally {
    c.release()
  }
}

async function insertExpense(
  c: pg.PoolClient,
  over: Record<string, unknown> = {},
): Promise<string> {
  const v = {
    group_id: ids.group,
    payer_member_id: ids.payer,
    description: 'Test',
    category_id: ids.food,
    occurred_on: '2024-03-20',
    amount_minor: 1000,
    currency: 'USD',
    fx_rate: 1,
    fx_quote_ccy: 'USD',
    fx_source: 'seed',
    group_amount_minor: 1000,
    split_type: 'equal',
    ...over,
  }
  const cols = Object.keys(v)
  const { rows } = await c.query(
    `insert into public.expenses (${cols.join(', ')})
     values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(v),
  )
  return rows[0].id
}

async function insertSplit(
  c: pg.PoolClient,
  expense: string,
  member: string,
  share: number,
  owed = share,
  group = ids.group,
) {
  await c.query(
    `insert into public.expense_splits
       (expense_id, group_id, member_id, share_minor, owed_minor)
     values ($1, $2, $3, $4, $5)`,
    [expense, group, member, share, owed],
  )
}

const deleteExpense = (id: () => string) => async (c: pg.PoolClient) => {
  await c.query('delete from public.expenses where id = $1', [id()])
}

describe('ledger integrity', () => {
  it('accepts a balanced expense (control)', async () => {
    let id = ''
    const err = await attempt(
      async (c) => {
        id = await insertExpense(c)
        await insertSplit(c, id, ids.payer, 500)
        await insertSplit(c, id, ids.member, 500)
      },
      deleteExpense(() => id),
    )
    expect(err).toBeNull()
  })

  it('rejects, at commit, splits that do not sum to the amount', async () => {
    const err = await attempt(async (c) => {
      const id = await insertExpense(c)
      await insertSplit(c, id, ids.payer, 500)
      await insertSplit(c, id, ids.member, 499)
    })
    expect(err?.message).toBe('SPLIT_SUM_MISMATCH')
  })

  it('rejects owed amounts that do not sum to the converted amount', async () => {
    const err = await attempt(async (c) => {
      const id = await insertExpense(c)
      await insertSplit(c, id, ids.payer, 500, 501)
      await insertSplit(c, id, ids.member, 500, 500)
    })
    expect(err?.message).toBe('SPLIT_SUM_MISMATCH')
  })

  it('rejects an expense with no splits', async () => {
    const err = await attempt(async (c) => {
      await insertExpense(c)
    })
    expect(err?.message).toBe('SPLITS_MISSING')
  })

  it('rejects deleting one split of a seeded expense', async () => {
    const err = await attempt(async (c) => {
      await c.query(
        `delete from public.expense_splits
          where ctid = (select ctid from public.expense_splits
                         where expense_id = $1 limit 1)`,
        [ids.expense],
      )
    })
    expect(err?.message).toBe('SPLIT_SUM_MISMATCH')
  })

  it("rejects changing an expense's amount without its splits", async () => {
    const err = await attempt(async (c) => {
      await c.query(
        'update public.expenses set amount_minor = amount_minor + 1 where id = $1',
        [ids.expense],
      )
    })
    expect(err?.message).toBe('SPLIT_SUM_MISMATCH')
  })

  it("rejects a split for another group's member (composite FK)", async () => {
    const err = await attempt(async (c) => {
      const id = await insertExpense(c)
      await insertSplit(c, id, ids.foreign, 1000)
    })
    expect(err?.code).toBe('23503')
  })

  it('rejects a split that names the wrong group for its expense', async () => {
    const err = await attempt(async (c) => {
      const id = await insertExpense(c)
      await insertSplit(c, id, ids.foreign, 1000, 1000, ids.other)
    })
    expect(err?.code).toBe('23503')
  })

  it('rejects a payer from another group', async () => {
    const err = await attempt(async (c) => {
      await insertExpense(c, { payer_member_id: ids.foreign })
    })
    expect(err?.code).toBe('23503')
  })

  it("rejects another group's custom category", async () => {
    const err = await attempt(async (c) => {
      await insertExpense(c, { category_id: ids.customCategory })
    })
    expect(err?.message).toBe('CATEGORY_NOT_IN_GROUP')
  })

  it.each([
    ['a zero amount', { amount_minor: 0 }],
    ['a negative converted amount', { group_amount_minor: -1 }],
    ['a lowercase currency', { currency: 'usd', fx_quote_ccy: 'usd' }],
    ['a same-currency rate other than 1', { fx_rate: 1.1 }],
    ['a zero rate', { currency: 'EUR', fx_rate: 0 }],
    ['a NaN rate', { currency: 'EUR', fx_rate: 'NaN' }],
    ['an infinite rate', { currency: 'EUR', fx_rate: 'Infinity' }],
    ['an unknown split type', { split_type: 'itemized' }],
    ['an unknown rate source', { fx_source: 'guess' }],
    ['a blank description', { description: '  ' }],
  ])('rejects an expense with %s (CHECK)', async (_label, over) => {
    const err = await attempt(async (c) => {
      await insertExpense(c, over)
    })
    expect(err?.code).toBe('23514')
  })

  it('rejects a settlement to yourself and a non-positive one', async () => {
    const settle = (from: string, to: string, amount: number) =>
      attempt(async (c) => {
        await c.query(
          `insert into public.settlements
             (group_id, from_member, to_member, amount_minor, currency,
              fx_rate, fx_quote_ccy, fx_source, group_amount_minor, occurred_on)
           values ($1, $2, $3, $4, 'USD', 1, 'USD', 'seed', $4, '2024-03-20')`,
          [ids.group, from, to, amount],
        )
      })
    expect((await settle(ids.payer, ids.payer, 100))?.code).toBe('23514')
    expect((await settle(ids.payer, ids.member, 0))?.code).toBe('23514')
    expect((await settle(ids.payer, ids.foreign, 100))?.code).toBe('23503')
  })

  it('rejects a second member row for the same user in a group', async () => {
    const err = await attempt(async (c) => {
      await c.query(
        `insert into public.members (group_id, user_id, display_name, avatar_color, sort_order)
         select group_id, user_id, 'Twin', '#000000', 99
           from public.members where id = $1`,
        [ids.payer],
      )
    })
    expect(err?.code).toBe('23505')
  })
})
