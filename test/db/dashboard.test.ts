// #25: the dashboard's reads, as a seeded guest, through the app's own
// loader (lib/dashboard/read.ts) and a real PostgREST. Since #8 that
// loader reads through get_group_snapshot / get_group_list, so these run
// against the RPCs; the select lists are still checked on their own. Every amount must
// arrive as text, every row must arrive (no max_rows cap), and what the
// dashboard shows must reconcile with SQL over the base tables.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
  BALANCE_SELECT,
  EXPENSE_SELECT,
  SETTLEMENT_SELECT,
  SPLIT_SELECT,
} from '@/lib/dashboard/selects'
import {
  readDashboard,
  readGroupList,
  type Dashboard,
} from '@/lib/dashboard/read'
import {
  anonymousUser,
  rows,
  seedGuest,
  type SeededGroup,
  type User,
} from './api'
import { assertLocalApiUrl } from './local-url'
import { pool } from './pool'

const q = (select: string) => `select=${encodeURIComponent(select)}`

/** A supabase-js client acting as `user` (RLS applies), like the app's. */
function clientFor(user: User): SupabaseClient {
  return createClient(
    assertLocalApiUrl(process.env.API_URL),
    process.env.PUBLISHABLE_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${user.token}` } },
    },
  )
}

async function seeded(user: User): Promise<Map<string, string>> {
  const res = await seedGuest(user)
  if (res.status !== 200) throw new Error(JSON.stringify(res))
  return new Map(
    (res.body as SeededGroup[]).map((g) => [g.sample_id, g.group_id]),
  )
}

/** Per-member totals straight from the base tables (not the view). */
async function sqlTotals(groupId: string) {
  const { rows: members } = await pool.query<{
    id: string
    paid: string
    owed: string
    out: string
    in: string
  }>(
    `select m.id::text,
       coalesce((select sum(e.group_amount_minor) from public.expenses e
                  where e.payer_member_id = m.id), 0)::text as paid,
       coalesce((select sum(s.owed_minor) from public.expense_splits s
                  where s.member_id = m.id), 0)::text as owed,
       coalesce((select sum(t.group_amount_minor) from public.settlements t
                  where t.from_member = m.id), 0)::text as out,
       coalesce((select sum(t.group_amount_minor) from public.settlements t
                  where t.to_member = m.id), 0)::text as in
       from public.members m where m.group_id = $1`,
    [groupId],
  )
  const { rows: spent } = await pool.query<{ total: string; n: number }>(
    `select coalesce(sum(group_amount_minor), 0)::text as total,
            count(*)::int as n
       from public.expenses where group_id = $1`,
    [groupId],
  )
  return { members, spent: BigInt(spent[0].total), expenses: spent[0].n }
}

/** The dashboard's figures reconcile with SQL, and every split sums. */
async function expectReconciled(dashboard: Dashboard, groupId: string) {
  const sql = await sqlTotals(groupId)
  const expenses = dashboard.activity.filter((i) => i.kind === 'expense')
  expect(expenses).toHaveLength(sql.expenses)
  expect(expenses.reduce((sum, e) => sum + e.groupAmount, 0n)).toBe(sql.spent)

  expect(dashboard.balances).not.toBeNull()
  for (const m of sql.members) {
    const b = dashboard.balances!.get(m.id)!
    expect(b.paid).toBe(BigInt(m.paid))
    expect(b.owed).toBe(BigInt(m.owed))
    expect(b.settledOut).toBe(BigInt(m.out))
    expect(b.settledIn).toBe(BigInt(m.in))
    expect(b.net).toBe(
      BigInt(m.paid) - BigInt(m.owed) + BigInt(m.out) - BigInt(m.in),
    )
  }

  // Each expense's splits sum to it: shares in the original currency,
  // owed amounts in the group's.
  for (const e of expenses) {
    expect(e.splits.length).toBeGreaterThan(0)
    expect(e.splits.reduce((sum, s) => sum + s.share, 0n)).toBe(e.amount)
    expect(e.splits.reduce((sum, s) => sum + s.owed, 0n)).toBe(e.groupAmount)
  }
}

describe('dashboard reads', () => {
  let guest: User
  let groups: Map<string, string>
  let japan: string

  beforeAll(async () => {
    guest = await anonymousUser()
    groups = await seeded(guest)
    japan = groups.get('grp_japan_2024')!
  })

  it('lists Trip to Japan first for a fresh guest, with a net in each', async () => {
    const list = await readGroupList(clientFor(guest), guest.id)
    expect(list.map((g) => g.name)).toEqual([
      'Trip to Japan',
      'Camping Weekend',
      "Sarah's Birthday Present",
      'Office Lunch Crew',
      'Apartment 4B',
    ])
    expect(list[0].yourNet).toBe(21646n)
    expect(list.every((g) => g.yourNet !== null)).toBe(true)
  })

  it('sends every amount as text', async () => {
    const checks: [string, string, string[]][] = [
      [
        'group_balances',
        BALANCE_SELECT,
        [
          'paid_minor',
          'owed_minor',
          'settled_out_minor',
          'settled_in_minor',
          'net_minor',
        ],
      ],
      [
        'expenses',
        EXPENSE_SELECT,
        ['amount_minor', 'group_amount_minor', 'fx_rate'],
      ],
      ['expense_splits', SPLIT_SELECT, ['share_minor', 'owed_minor']],
      [
        'settlements',
        SETTLEMENT_SELECT,
        ['amount_minor', 'group_amount_minor'],
      ],
    ]
    for (const [table, select, fields] of checks) {
      const list = await rows(
        guest,
        `${table}?${q(select)}&group_id=eq.${japan}`,
      )
      expect(list.length).toBeGreaterThan(0)
      for (const row of list) {
        for (const field of fields) expect(typeof row[field]).toBe('string')
      }
    }
  })

  it("Trip to Japan: your position matches FM's figures", async () => {
    const dashboard = (await readDashboard(clientFor(guest), japan, guest.id))!
    const you = dashboard.members.find((m) => m.isYou)!
    const mine = dashboard.balances!.get(you.id)!
    // preview.jpg: you paid $1,123.04, your share $756.58; Jordan paid you
    // $150.00, so you're owed $216.46 (the mockup shows .47).
    expect(mine).toMatchObject({
      paid: 112304n,
      owed: 75658n,
      settledOut: 0n,
      settledIn: 15000n,
      net: 21646n,
    })
  })

  it('Trip to Japan: activity newest first, splits in member order', async () => {
    const { activity, members } = (await readDashboard(
      clientFor(guest),
      japan,
      guest.id,
    ))!
    expect(activity).toHaveLength(15)
    expect(activity[0]).toMatchObject({
      kind: 'expense',
      description: 'Convenience store runs (accumulated)',
      amount: 8340n,
      currency: 'JPY',
    })
    expect(activity[1]).toMatchObject({
      kind: 'settlement',
      amount: 8500n,
      currency: 'JPY',
    })
    const castle = activity.find(
      (i) => i.kind === 'expense' && i.description === 'Osaka Castle entry',
    )
    // Taylor was excluded: three splits, in the members' order.
    expect(
      castle?.kind === 'expense' && castle.splits.map((s) => s.memberId),
    ).toEqual(members.filter((m) => m.name !== 'Taylor Kim').map((m) => m.id))
  })

  it('every seeded group reconciles with SQL, and every split sums', async () => {
    for (const groupId of groups.values()) {
      const dashboard = await readDashboard(clientFor(guest), groupId, guest.id)
      await expectReconciled(dashboard!, groupId)
    }
  })

  it("carries the ledger revision and only this group's categories", async () => {
    const dashboard = (await readDashboard(clientFor(guest), japan, guest.id))!
    const { rows: g } = await pool.query<{ r: string }>(
      'select ledger_revision::text as r from public.groups where id = $1',
      [japan],
    )
    expect(dashboard.ledgerRevision).toBe(g[0]!.r)

    // A custom category in another of the guest's groups stays out.
    const other = groups.get('grp_apt_4b')!
    await pool.query(
      `insert into public.categories (group_id, name, icon)
       values ($1, 'Only there', 'tag'), ($2, 'Only here', 'tag')`,
      [other, japan],
    )
    const names = (await readDashboard(
      clientFor(guest),
      japan,
      guest.id,
    ))!.categories.map((c) => c.name)
    expect(names).toContain('Other')
    expect(names).toContain('Only here')
    expect(names).not.toContain('Only there')
    // Predefined first, the group's own after.
    expect(names.at(-1)).toBe('Only here')
  })

  it("shows another user none of it: the group is null, not someone's data", async () => {
    const stranger = await anonymousUser()
    expect(
      await readDashboard(clientFor(stranger), japan, stranger.id),
    ).toBeNull()
    expect(await readGroupList(clientFor(stranger), stranger.id)).toEqual([])
  })
})

describe('more rows than PostgREST returns at once (max_rows 1,000)', () => {
  it('reads all 1,251 splits of a 313-expense group and still reconciles', async () => {
    const guest = await anonymousUser()
    const groupId = (await seeded(guest)).get('grp_japan_2024')!
    // 300 more equal expenses, $4.00 four ways, written directly (there's
    // no write RPC yet): 1,200 splits on top of the sample's 51.
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(
        `with payer as (
           select id from public.members
            where group_id = $1 and user_id = $2),
         e as (
           insert into public.expenses
             (group_id, payer_member_id, description, category_id,
              occurred_on, amount_minor, currency, fx_rate, fx_quote_ccy,
              fx_source, group_amount_minor, split_type)
           select $1, (select id from payer), 'Bulk ' || g,
                  (select id from public.categories
                    where group_id is null and name = 'Other'),
                  date '2024-04-01', 400, 'USD', 1, 'USD', 'seed', 400, 'equal'
             from generate_series(1, 300) g
           returning id)
         insert into public.expense_splits
           (expense_id, group_id, member_id, share_minor, owed_minor)
         select e.id, $1, m.id, 100, 100
           from e cross join public.members m where m.group_id = $1`,
        [groupId, guest.id],
      )
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }

    const dashboard = (await readDashboard(
      clientFor(guest),
      groupId,
      guest.id,
    ))!
    const expenses = dashboard.activity.filter((i) => i.kind === 'expense')
    expect(expenses).toHaveLength(313)
    expect(expenses.reduce((n, e) => n + e.splits.length, 0)).toBe(1251)
    await expectReconciled(dashboard, groupId)
  })
})

describe('a user in many groups', () => {
  it('gets a net for each of 255 groups (one get_group_list read)', async () => {
    const guest = await anonymousUser()
    await seeded(guest)
    // 250 more empty groups with the guest as the only member.
    await pool.query(
      `with g as (
         insert into public.groups (name, default_currency, owner_id)
         select 'Many ' || n, 'USD', $1 from generate_series(1, 250) n
         returning id)
       insert into public.members
         (group_id, user_id, display_name, avatar_color, sort_order)
       select g.id, $1, 'You', '#6366F1', 0 from g`,
      [guest.id],
    )
    const list = await readGroupList(clientFor(guest), guest.id)
    expect(list).toHaveLength(255)
    expect(list.every((g) => g.yourNet !== null)).toBe(true)
    expect(
      list.filter((g) => g.name.startsWith('Many ')).map((g) => g.yourNet),
    ).toEqual(Array(250).fill(0n))
  })
})
