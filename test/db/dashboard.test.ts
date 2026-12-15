// #25: the dashboard's exact PostgREST selects, as a seeded guest. Every
// amount must arrive as text (never a JSON number), parse to the values
// the database holds, and stay inside the guest's own groups.
import {
  BALANCE_SELECT,
  EXPENSE_SELECT,
  GROUP_SELECT,
  MEMBER_SELECT,
  SETTLEMENT_SELECT,
  SPLIT_SELECT,
} from '@/lib/dashboard/selects'
import {
  buildActivity,
  parseBalanceRow,
  parseExpenseRow,
  parseGroupRow,
  parseSettlementRow,
  parseSplitRow,
  sortGroups,
} from '@/lib/dashboard/rows'
import {
  anonymousUser,
  rows,
  seedGuest,
  type SeededGroup,
  type User,
} from './api'
import { pool } from './pool'

const q = (select: string) => `select=${encodeURIComponent(select)}`

describe('dashboard selects', () => {
  let guest: User
  let japan: string

  beforeAll(async () => {
    guest = await anonymousUser()
    const res = await seedGuest(guest)
    if (res.status !== 200) throw new Error(JSON.stringify(res))
    japan = (res.body as SeededGroup[]).find(
      (g) => g.sample_id === 'grp_japan_2024',
    )!.group_id
  })

  it('lists Trip to Japan first for a fresh guest', async () => {
    const groups = (await rows(guest, `groups?${q(GROUP_SELECT)}`)).map(
      parseGroupRow,
    )
    expect(sortGroups(groups).map((g) => g.name)).toEqual([
      'Trip to Japan',
      'Camping Weekend',
      "Sarah's Birthday Present",
      'Office Lunch Crew',
      'Apartment 4B',
    ])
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

  it("parses to the view's values; the guest's Trip to Japan position matches FM's", async () => {
    const balances = (
      await rows(
        guest,
        `group_balances?${q(BALANCE_SELECT)}&group_id=eq.${japan}`,
      )
    ).map(parseBalanceRow)
    const { rows: db } = await pool.query(
      `select member_id::text, net_minor::text from public.group_balances
        where group_id = $1`,
      [japan],
    )
    expect(new Map(balances.map((b) => [b.memberId, b.net]))).toEqual(
      new Map(db.map((r) => [r.member_id, BigInt(r.net_minor)])),
    )
    expect(balances.reduce((sum, b) => sum + b.net, 0n)).toBe(0n)

    const members = await rows<{ id: string; user_id: string | null }>(
      guest,
      `members?${q(MEMBER_SELECT)}&group_id=eq.${japan}`,
    )
    const you = members.find((m) => m.user_id === guest.id)!
    const mine = balances.find((b) => b.memberId === you.id)!
    // preview.jpg: you paid $1,123.04, your share $756.58.
    expect(mine.paid).toBe(112304n)
    expect(mine.owed).toBe(75658n)
    expect(mine.net).toBe(
      mine.paid - mine.owed + mine.settledOut - mine.settledIn,
    )
  })

  it('builds the activity: 13 expenses with their splits, 2 settlements, newest first', async () => {
    const [expenses, settlements, splits] = await Promise.all([
      rows(guest, `expenses?${q(EXPENSE_SELECT)}&group_id=eq.${japan}`),
      rows(guest, `settlements?${q(SETTLEMENT_SELECT)}&group_id=eq.${japan}`),
      rows(guest, `expense_splits?${q(SPLIT_SELECT)}&group_id=eq.${japan}`),
    ])
    const activity = buildActivity(
      expenses.map(parseExpenseRow),
      settlements.map(parseSettlementRow),
      splits.map(parseSplitRow),
    )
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
    // Osaka Castle: Taylor was excluded, so three splits.
    const castle = activity.find(
      (i) => i.kind === 'expense' && i.description === 'Osaka Castle entry',
    )
    expect(castle?.kind === 'expense' && castle.splits).toHaveLength(3)
  })

  it('shows another user none of it', async () => {
    const stranger = await anonymousUser()
    const paths = [
      `groups?${q(GROUP_SELECT)}&id=eq.${japan}`,
      `members?${q(MEMBER_SELECT)}&group_id=eq.${japan}`,
      `group_balances?${q(BALANCE_SELECT)}&group_id=eq.${japan}`,
      `expenses?${q(EXPENSE_SELECT)}&group_id=eq.${japan}`,
      `expense_splits?${q(SPLIT_SELECT)}&group_id=eq.${japan}`,
      `settlements?${q(SETTLEMENT_SELECT)}&group_id=eq.${japan}`,
    ]
    for (const path of paths) expect(await rows(stranger, path)).toEqual([])
  })
})
