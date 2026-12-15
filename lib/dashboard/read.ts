/**
 * The dashboard's reads, given a Supabase client acting as the user (RLS
 * limits every query to their groups). No Next or React here, so the DB
 * tests run this exact code against the local stack; queries.ts wraps it
 * for the app (server-only, cached per request).
 *
 * Every table is read in full through fetchAll (paginated, ordered by a
 * unique key), never capped at PostgREST's max_rows.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll, type Page } from './paginate'
import {
  balancesByMember,
  buildActivity,
  compare,
  LedgerError,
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

type Row = Record<string, unknown>
// A select() query before its order and range: what a filter narrows.
type Query = ReturnType<ReturnType<SupabaseClient['from']>['select']>

/** Ids per `in.(…)` filter: about 3.7 kB of URL at 37 bytes an id. */
export const ID_CHUNK = 100

/** `items` in consecutive runs of at most `size`. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('Bad chunk size')
  const runs: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    runs.push(items.slice(i, i + size))
  }
  return runs
}

export interface GroupListEntry extends Group {
  /** Your net in this group, or null if it can't be shown consistently. */
  yourNet: bigint | null
}

export interface Dashboard {
  group: Group
  members: Member[]
  activity: ActivityItem[]
  /** One per member, checked; null when the ledger doesn't reconcile. */
  balances: Map<string, Balance> | null
}

/** Every row of `table` matching `filter`, ordered by `keys` (unique). */
function all(
  supabase: SupabaseClient,
  table: string,
  select: string,
  keys: string[],
  filter: (q: Query) => Query,
  what: string,
): Promise<Row[]> {
  return fetchAll<Row>((from, to) => {
    let q = filter(supabase.from(table).select(select, { count: 'exact' }))
    for (const key of keys) q = q.order(key, { ascending: true })
    return q.range(from, to) as PromiseLike<Page<Row>>
  }, what)
}

export async function readGroupList(
  supabase: SupabaseClient,
  userId: string,
): Promise<GroupListEntry[]> {
  const [groups, mine] = await Promise.all([
    all(supabase, 'groups', GROUP_SELECT, ['id'], (q) => q, 'your groups'),
    all(
      supabase,
      'members',
      MEMBER_SELECT,
      ['id'],
      (q) => q.eq('user_id', userId),
      'your memberships',
    ),
  ])
  // The ids go in the URL (member_id=in.(…)): a request per chunk keeps
  // it short however many groups the user is in (an over-long URL is
  // refused with HTTP 414).
  const memberIds = mine.map((m) => String(m.id))
  const balances = (
    await Promise.all(
      chunk(memberIds, ID_CHUNK).map((ids) =>
        all(
          supabase,
          'group_balances',
          BALANCE_SELECT,
          ['member_id'],
          (q) => q.in('member_id', ids),
          'your balances',
        ),
      ),
    )
  ).flat()
  const netByGroup = new Map<string, bigint>()
  for (const row of balances) {
    netByGroup.set(String(row.group_id), parseBalanceRow(row).net)
  }
  return sortGroups(groups.map(parseGroupRow)).map((g) => ({
    ...g,
    yourNet: netByGroup.get(g.id) ?? null,
  }))
}

/** One group's dashboard, or null if this user can't see it. */
export async function readDashboard(
  supabase: SupabaseClient,
  groupId: string,
  userId: string,
): Promise<Dashboard | null> {
  const inGroup = (q: Query) => q.eq('group_id', groupId)
  const [group, members, balances, expenses, splits, settlements] =
    await Promise.all([
      all(
        supabase,
        'groups',
        GROUP_SELECT,
        ['id'],
        (q) => q.eq('id', groupId),
        'the group',
      ),
      all(supabase, 'members', MEMBER_SELECT, ['id'], inGroup, 'members'),
      all(
        supabase,
        'group_balances',
        BALANCE_SELECT,
        ['member_id'],
        inGroup,
        'balances',
      ),
      all(supabase, 'expenses', EXPENSE_SELECT, ['id'], inGroup, 'expenses'),
      all(
        supabase,
        'expense_splits',
        SPLIT_SELECT,
        ['expense_id', 'member_id'],
        inGroup,
        'splits',
      ),
      all(
        supabase,
        'settlements',
        SETTLEMENT_SELECT,
        ['id'],
        inGroup,
        'settlements',
      ),
    ])
  // RLS hides a group from non-members: the same as one that doesn't exist.
  if (group.length === 0) return null
  const parsedMembers = members
    .map((m) => parseMemberRow(m, userId))
    .sort((a, b) => compare(a.sortOrder, b.sortOrder) || compare(a.id, b.id))

  let checked: Map<string, Balance> | null
  try {
    checked = balancesByMember(parsedMembers, balances.map(parseBalanceRow))
    if (!parsedMembers.some((m) => m.isYou)) {
      throw new LedgerError('you are not a member')
    }
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error
    checked = null
  }

  return {
    group: parseGroupRow(group[0]),
    members: parsedMembers,
    balances: checked,
    activity: buildActivity(
      expenses.map(parseExpenseRow),
      settlements.map(parseSettlementRow),
      splits.map(parseSplitRow),
      parsedMembers,
    ),
  }
}
