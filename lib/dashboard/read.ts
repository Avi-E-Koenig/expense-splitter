/**
 * The dashboard's reads, given a Supabase client acting as the user (RLS
 * applies inside the RPCs, which are SECURITY INVOKER). No Next or React
 * here, so the DB tests run this exact code against the local stack;
 * queries.ts wraps it for the app (server-only, cached per request).
 *
 * Money comes from one statement each (docs/ledger-writes.md):
 * get_group_snapshot for a group's page and get_group_list for the
 * sidebar. Each is one MVCC snapshot, so an expense can't show in the
 * activity but not in the balances. Both return one jsonb value, so
 * PostgREST's max_rows doesn't cap them. Categories (no money) are read
 * separately: a category added between the two reads changes nothing a
 * balance depends on.
 */
import { parseRebaseEntries, type RebaseEntry } from '@/lib/groups/rebase'
import { splitTypesOf, type SplitType } from '@/lib/expenses/split-contract'
import { snapshotLedgerEdit } from '@/lib/ledger/edit-contract'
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

type Row = Record<string, unknown>

export interface GroupListEntry extends Group {
  /** Your net in this group, or null if it can't be shown consistently. */
  yourNet: bigint | null
}

export interface Category {
  id: string
  name: string
  /** A Lucide name from public.category_icons(). */
  icon: string
}

export interface Dashboard {
  group: Group
  /** groups.ledger_revision as of this read (decimal string). */
  ledgerRevision: string
  /** The edit/delete RPCs exist (#11: snapshot capabilities.ledger_edit). */
  ledgerEdit: boolean
  members: Member[]
  activity: ActivityItem[]
  /** One per member, checked; null when the ledger doesn't reconcile. */
  balances: Map<string, Balance> | null
  /** The predefined categories, then the group's own, by name. */
  categories: Category[]
  /** The split methods save_expense takes (capabilities, #10). */
  splitTypes: SplitType[]
  /** The owner can change the currency (#20: capabilities.currency_rebase). */
  currencyRebase: boolean
  /** The group's currency changes, newest first (#20's audit list). */
  rebases: RebaseEntry[]
}

function bad(what: string): never {
  throw new Error(`Unexpected snapshot: ${what}`)
}

function object(value: unknown, what: string): Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    bad(what)
  }
  return value as Row
}

function list(row: Row, field: string): unknown[] {
  const value = row[field]
  if (!Array.isArray(value)) bad(field)
  return value
}

function revision(row: Row): string {
  const value = row.ledger_revision
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    bad('ledger_revision')
  }
  return value
}

/** Members in display order, as the snapshot gives them (checked again). */
function members(row: Row, userId: string): Member[] {
  return list(row, 'members')
    .map((m) => parseMemberRow(m, userId))
    .sort((a, b) => compare(a.sortOrder, b.sortOrder) || compare(a.id, b.id))
}

/**
 * Balances keyed by member, or null when they don't reconcile (or the
 * caller isn't a member): never a partial or "settled up" stand-in.
 */
function checkedBalances(
  all: readonly Member[],
  row: Row,
): Map<string, Balance> | null {
  try {
    const checked = balancesByMember(
      all,
      list(row, 'balances').map(parseBalanceRow),
    )
    if (!all.some((m) => m.isYou)) {
      throw new LedgerError('you are not a member')
    }
    return checked
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error
    return null
  }
}

/** A boolean capability; absent (an older database) = false. */
function capability(snapshot: Row, name: string): boolean {
  const caps = snapshot.capabilities
  if (typeof caps !== 'object' || caps === null) return false
  return (caps as Row)[name] === true
}

async function rpc(
  supabase: SupabaseClient,
  fn: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(`${fn} failed: ${error.message}`)
  return data
}

export async function readGroupList(
  supabase: SupabaseClient,
  userId: string,
): Promise<GroupListEntry[]> {
  const data = await rpc(supabase, 'get_group_list')
  if (!Array.isArray(data)) bad('group list')
  // The SQL orders them too; sorted here so the sidebar's order doesn't
  // hang on it.
  const entries = data.map((value) => {
    const entry = object(value, 'group list entry')
    const group = parseGroupRow(entry.group)
    const all = members(entry, userId)
    const you = all.find((m) => m.isYou)
    const balances = checkedBalances(all, entry)
    return {
      ...group,
      yourNet: (you && balances?.get(you.id)?.net) ?? null,
    }
  })
  return sortGroups(entries)
}

/** One group's dashboard, or null if this user can't see it. */
export async function readDashboard(
  supabase: SupabaseClient,
  groupId: string,
  userId: string,
): Promise<Dashboard | null> {
  const [data, categories] = await Promise.all([
    rpc(supabase, 'get_group_snapshot', { p_group_id: groupId }),
    readCategories(supabase, groupId),
  ])
  // RLS hides a group from non-members: the same as one that doesn't exist.
  if (data === null) return null
  const snapshot = object(data, 'snapshot')
  const groupRow = object(snapshot.group, 'group')
  const all = members(snapshot, userId)
  return {
    group: parseGroupRow(groupRow),
    ledgerRevision: revision(groupRow),
    ledgerEdit: snapshotLedgerEdit(snapshot),
    members: all,
    balances: checkedBalances(all, snapshot),
    activity: buildActivity(
      list(snapshot, 'expenses').map(parseExpenseRow),
      list(snapshot, 'settlements').map(parseSettlementRow),
      list(snapshot, 'splits').map(parseSplitRow),
      all,
    ),
    categories,
    splitTypes: splitTypesOf(snapshot),
    currencyRebase: capability(snapshot, 'currency_rebase'),
    rebases: parseRebaseEntries(snapshot.rebases),
  }
}

/** The categories an expense in this group can take (RLS: members only). */
async function readCategories(
  supabase: SupabaseClient,
  groupId: string,
): Promise<Category[]> {
  const rows = await fetchAll<Row>(
    (from, to) =>
      supabase
        .from('categories')
        .select('id,name,icon,group_id', { count: 'exact' })
        // The predefined ones, and this group's (not the user's other
        // groups', which RLS would also show).
        .or(`group_id.is.null,group_id.eq.${groupId}`)
        .order('id', { ascending: true })
        .range(from, to) as PromiseLike<Page<Row>>,
    'categories',
  )
  const parsed = rows.map((r) => {
    if (
      typeof r.id !== 'string' ||
      typeof r.name !== 'string' ||
      typeof r.icon !== 'string'
    ) {
      bad('category')
    }
    return { id: r.id, name: r.name, icon: r.icon, own: r.group_id !== null }
  })
  return parsed
    .sort(
      (a, b) =>
        compare(Number(a.own), Number(b.own)) || a.name.localeCompare(b.name),
    )
    .map(({ id, name, icon }) => ({ id, name, icon }))
}
