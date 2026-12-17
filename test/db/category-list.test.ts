// #14: what the category settings read, as a member through PostgREST.
// The list: the predefined nine, then the group's own by name, each with
// its icon. The delete confirm's count: expensesByCategory over the
// dashboard's activity must equal what delete_category then moves, for
// a group with more expenses than any page of activity would hold.
import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { readGroupCategories } from '@/lib/dashboard/categories'
import { readDashboard } from '@/lib/dashboard/read'
import { expensesByCategory } from '@/lib/groups/categories'
import { permanentUser, type User } from './api'
import { newGroup, rpc, type CreateResult } from './groups'
import { otherCategory, saveExpense } from './ledger'
import { assertLocalApiUrl } from './local-url'
import { body, createdCategory } from '../body'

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

const today = () => new Date().toISOString().slice(0, 10)

describe('category settings reads', () => {
  let owner: User
  let g: CreateResult

  beforeAll(async () => {
    owner = await permanentUser()
    g = await newGroup(owner)
  })

  async function category(name: string, icon = 'zap', group = g) {
    const res = await rpc(owner, 'create_category', {
      p_group_id: group.group_id,
      p_request_id: randomUUID(),
      p_name: name,
      p_icon: icon,
    })
    return body('category', res, createdCategory).category_id
  }

  function expense(categoryId: string) {
    return saveExpense(owner, {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_amount_minor: '100',
      p_currency: 'USD',
      p_payer_member_id: g.member_id,
      p_participant_ids: [g.member_id],
      p_occurred_on: today(),
      p_category_id: categoryId,
      p_description: 'Ride',
    })
  }

  it('lists the predefined nine, then this group’s own by name, with icons', async () => {
    const other = await newGroup(owner)
    await category('Zebra', 'car')
    await category('Apple', 'bed')
    await category('Not here', 'zap', other)
    const list = await readGroupCategories(clientFor(owner), g.group_id)
    expect(list.filter((c) => !c.own)).toHaveLength(9)
    expect(list.slice(0, 9).every((c) => !c.own)).toBe(true)
    expect(list.slice(9)).toEqual([
      { id: expect.any(String), name: 'Apple', icon: 'bed', own: true },
      { id: expect.any(String), name: 'Zebra', icon: 'car', own: true },
    ])
    expect(list.find((c) => c.name === 'Other')).toMatchObject({
      icon: 'ellipsis',
      own: false,
    })
  })

  it('the confirm’s count is what the delete moves, past any activity page', async () => {
    const taxi = await category('Taxi', 'car')
    const otherId = await otherCategory()
    // 130 in Taxi, 5 elsewhere: more than a first page of activity would
    // show (a future pagination, #22, must not shrink the confirm's count).
    for (let i = 0; i < 135; i += 15) {
      const batch = Array.from({ length: 15 }, (_, k) =>
        expense(i + k < 130 ? taxi : otherId),
      )
      for (const res of await Promise.all(batch)) expect(res.status).toBe(200)
    }
    const dashboard = await readDashboard(
      clientFor(owner),
      g.group_id,
      owner.id,
    )
    const shown = expensesByCategory(dashboard!.activity).get('Taxi')
    expect(shown).toBe(130)
    const res = await rpc(owner, 'delete_category', {
      p_group_id: g.group_id,
      p_request_id: randomUUID(),
      p_category_id: taxi,
      p_expected_revision: dashboard!.ledgerRevision,
    })
    expect(res.status).toBe(200)
    expect((res.body as { moved_count: string }).moved_count).toBe(
      String(shown),
    )
  })
})
