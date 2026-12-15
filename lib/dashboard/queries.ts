/**
 * The dashboard's reads, as the signed-in user: RLS limits every query to
 * the groups they're an active member of. Server-only: the Next build
 * fails if a client component imports this file.
 *
 * `cache()` dedupes per request, so the layout (group list), the page and
 * generateMetadata share one round of queries.
 */
import 'server-only'
import { cache } from 'react'
import { createReadOnlyClient } from '@/lib/supabase/server'
import {
  buildActivity,
  parseBalanceRow,
  parseExpenseRow,
  parseGroupRow,
  parseMemberRow,
  parseSettlementRow,
  parseSplitRow,
  sortGroups,
  type ActivityItem,
  type Balance,
  type Group,
  type Member,
} from './rows'
import {
  BALANCE_SELECT,
  EXPENSE_SELECT,
  GROUP_SELECT,
  MEMBER_SELECT,
  SETTLEMENT_SELECT,
  SPLIT_SELECT,
} from './selects'

export interface GroupListEntry extends Group {
  /** The user's net in this group; null if they have no member row. */
  yourNet: bigint | null
}

export interface Dashboard {
  group: Group
  members: Member[]
  balances: Balance[]
  activity: ActivityItem[]
}

// A failed query is an error page, never an empty dashboard.
function rowsOf<T>(
  result: { data: T[] | null; error: unknown },
  what: string,
): T[] {
  if (result.error || !result.data) throw new Error(`Could not load ${what}`)
  return result.data
}

/** The signed-in user's id (verified JWT), or null without a session. */
export const currentUserId = cache(async (): Promise<string | null> => {
  const supabase = await createReadOnlyClient()
  const { data } = await supabase.auth.getClaims()
  const sub = data?.claims?.sub
  return typeof sub === 'string' ? sub : null
})

/** The user's groups, newest first, each with their own net. */
export const loadGroupList = cache(async (): Promise<GroupListEntry[]> => {
  const userId = await currentUserId()
  if (!userId) return []
  const supabase = await createReadOnlyClient()
  const [groups, mine] = await Promise.all([
    supabase.from('groups').select(GROUP_SELECT),
    supabase.from('members').select(MEMBER_SELECT).eq('user_id', userId),
  ])
  const myMembers = rowsOf(mine, 'your memberships') as unknown as {
    id: string
    group_id: string
  }[]
  const balances = myMembers.length
    ? rowsOf(
        await supabase
          .from('group_balances')
          .select(BALANCE_SELECT)
          .in(
            'member_id',
            myMembers.map((m) => m.id),
          ),
        'your balances',
      )
    : []
  const netByGroup = new Map<string, bigint>()
  for (const row of balances as unknown as { group_id: string }[]) {
    netByGroup.set(row.group_id, parseBalanceRow(row).net)
  }
  return sortGroups(rowsOf(groups, 'your groups').map(parseGroupRow)).map(
    (g) => ({ ...g, yourNet: netByGroup.get(g.id) ?? null }),
  )
})

/** One group's dashboard, or null if it doesn't exist for this user. */
export const loadDashboard = cache(
  async (groupId: string): Promise<Dashboard | null> => {
    const userId = await currentUserId()
    if (!userId) return null
    const supabase = await createReadOnlyClient()
    const [group, members, balances, expenses, splits, settlements] =
      await Promise.all([
        supabase
          .from('groups')
          .select(GROUP_SELECT)
          .eq('id', groupId)
          .maybeSingle(),
        supabase.from('members').select(MEMBER_SELECT).eq('group_id', groupId),
        supabase
          .from('group_balances')
          .select(BALANCE_SELECT)
          .eq('group_id', groupId),
        supabase
          .from('expenses')
          .select(EXPENSE_SELECT)
          .eq('group_id', groupId),
        supabase
          .from('expense_splits')
          .select(SPLIT_SELECT)
          .eq('group_id', groupId),
        supabase
          .from('settlements')
          .select(SETTLEMENT_SELECT)
          .eq('group_id', groupId),
      ])
    if (group.error) throw new Error('Could not load the group')
    // RLS hides a group from non-members: the same as one that doesn't exist.
    if (!group.data) return null
    return {
      group: parseGroupRow(group.data),
      members: rowsOf(members, 'members')
        .map((m) => parseMemberRow(m, userId))
        .sort((a, b) => a.sortOrder - b.sortOrder),
      balances: rowsOf(balances, 'balances').map(parseBalanceRow),
      activity: buildActivity(
        rowsOf(expenses, 'expenses').map(parseExpenseRow),
        rowsOf(settlements, 'settlements').map(parseSettlementRow),
        rowsOf(splits, 'splits').map(parseSplitRow),
      ),
    }
  },
)
