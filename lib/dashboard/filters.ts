/**
 * The dashboard's filters (#14): category, date range and member, all
 * combinable, kept in the URL as the only state.
 *
 * `?category=Food+%26+Drink&from=2024-03-01&to=2024-03-31&member=<id>&role=payer`
 *
 * - category: a category *name*. Names are unique per group (case
 *   insensitive), and the snapshot's expense rows carry the name, not the
 *   id; the charts already group by name.
 * - from / to: inclusive "YYYY-MM-DD", compared as text (no Date objects,
 *   so no time-zone drift). from > to is reported, not silently dropped.
 * - member + role: payer, participant or any (the default, left out of
 *   the URL so every filter state has one canonical URL).
 *
 * Unknown or malformed values are dropped, never thrown: a hand-edited or
 * stale URL (a category since deleted) still shows the dashboard.
 */
import type { ChartFilters } from '@/lib/charts/types'
import { formatDay } from './present'
import type { ActivityItem } from './rows'

export const MEMBER_ROLES = ['any', 'payer', 'participant'] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]

export interface DashboardFilters {
  category: string | null
  from: string | null
  to: string | null
  member: string | null
  role: MemberRole
}

export const DEFAULT_FILTERS: DashboardFilters = Object.freeze({
  category: null,
  from: null,
  to: null,
  member: null,
  role: 'any',
})

export interface ParsedFilters {
  filters: DashboardFilters
  /** from is after to: neither date is applied, and the form says why. */
  rangeError: boolean
}

type SearchParams = Record<string, string | string[] | undefined>

/** A single value; a repeated parameter is ambiguous, so it's dropped. */
function one(params: SearchParams, key: string): string | null {
  const value = params[key]
  return typeof value === 'string' && value !== '' ? value : null
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** A real calendar day as "YYYY-MM-DD" (rejects 2024-02-30). */
export function isDay(value: string): boolean {
  const m = DAY.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  // Year 0000 doesn't exist; the ledger's floor is 0001-01-01.
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return d <= days
}

const fold = (name: string) => name.normalize('NFC').toLowerCase()

/**
 * The URL's category: its exact name first, else the one name that matches
 * after NFC and lower-casing. Postgres (DUPLICATE_NAME) and JS case tables
 * differ by Unicode version, so two DB-distinct names can fold alike here:
 * that ambiguity picks nothing rather than guessing.
 */
function matchCategory(names: readonly string[], raw: string): string | null {
  if (names.includes(raw)) return raw
  const folded = fold(raw)
  const hits = names.filter((name) => fold(name) === folded)
  return hits.length === 1 ? hits[0] : null
}

export function parseFilters(
  params: SearchParams,
  known: { categories: readonly string[]; memberIds: readonly string[] },
): ParsedFilters {
  const rawCategory = one(params, 'category')
  const category = rawCategory
    ? matchCategory(known.categories, rawCategory)
    : null
  const rawMember = one(params, 'member')?.toLowerCase() ?? null
  const member =
    rawMember && known.memberIds.includes(rawMember) ? rawMember : null
  const rawRole = one(params, 'role')
  const role: MemberRole =
    member && MEMBER_ROLES.includes(rawRole as MemberRole)
      ? (rawRole as MemberRole)
      : 'any'
  const date = (key: string) => {
    const value = one(params, key)
    return value && isDay(value) ? value : null
  }
  const from = date('from')
  const to = date('to')
  return {
    filters: { category, from, to, member, role },
    rangeError: from !== null && to !== null && from > to,
  }
}

/** The canonical query string ("" with no filters), fixed key order. */
export function filtersToSearch(filters: DashboardFilters): string {
  const params = new URLSearchParams()
  if (filters.category) params.set('category', filters.category)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (filters.member) {
    params.set('member', filters.member)
    if (filters.role !== 'any') params.set('role', filters.role)
  }
  const search = params.toString()
  return search ? `?${search}` : ''
}

export function isFiltering(filters: DashboardFilters): boolean {
  return filtersToSearch(filters) !== ''
}

/** The dates actually applied: none while the range is inverted. */
export function effectiveFilters({
  filters,
  rangeError,
}: ParsedFilters): DashboardFilters {
  return rangeError ? { ...filters, from: null, to: null } : filters
}

/**
 * The activity rows that match, in their original order. Settlements have
 * no category and aren't spending, so only a date-only filter keeps them.
 */
export function applyFilters(
  items: readonly ActivityItem[],
  filters: DashboardFilters,
): ActivityItem[] {
  const { category, from, to, member, role } = filters
  const expenseOnly = category !== null || member !== null
  return items.filter((item) => {
    if (from && item.occurredOn < from) return false
    if (to && item.occurredOn > to) return false
    if (item.kind === 'settlement') return !expenseOnly
    if (category && item.category.name !== category) return false
    if (member) {
      const paid = item.payerId === member
      const shared = item.splits.some((s) => s.memberId === member)
      if (role === 'payer' && !paid) return false
      if (role === 'participant' && !shared) return false
      if (role === 'any' && !paid && !shared) return false
    }
    return true
  })
}

/** The same filters, in the charts' terms (#15). */
export function toChartFilters(filters: DashboardFilters): ChartFilters {
  return {
    ...(filters.category && { categories: [filters.category] }),
    ...(filters.from && { from: filters.from }),
    ...(filters.to && { to: filters.to }),
    ...(filters.member && {
      memberIds: [filters.member],
      memberRole: filters.role,
    }),
  }
}

export const FILTER_KEYS = ['category', 'from', 'to', 'member', 'role']

/**
 * `search` with its filter params replaced by the canonical ones; other
 * params (the add-expense sheet's ?add=expense) keep their place.
 */
export function withFilters(search: string, filters: DashboardFilters): string {
  const params = new URLSearchParams(search)
  for (const key of FILTER_KEYS) params.delete(key)
  for (const [key, value] of new URLSearchParams(filtersToSearch(filters))) {
    params.append(key, value)
  }
  const q = params.toString()
  return q ? `?${q}` : ''
}

/**
 * The query to redirect to when the request's isn't canonical (a native
 * form submit or a hand-edited URL can carry empty fields, the default
 * role or reordered params), or null when it already is.
 */
export function canonicalSearch(
  search: string,
  filters: DashboardFilters,
): string | null {
  // Only the filter params are compared, so another param's position
  // (the sheet appends ?add=expense after them) never causes a redirect.
  const current = new URLSearchParams(search)
  for (const key of [...current.keys()]) {
    if (!FILTER_KEYS.includes(key)) current.delete(key)
  }
  const canonical = new URLSearchParams(filtersToSearch(filters))
  return current.toString() === canonical.toString()
    ? null
    : withFilters(search, filters)
}

const ROLE_PHRASE: Record<MemberRole, string> = {
  any: 'involving',
  payer: 'paid by',
  participant: 'shared by',
}

/** "Food & Drink · Mar 1, 2024 – Mar 31, 2024 · paid by Alex" */
export function describeFilters(
  filters: DashboardFilters,
  memberNames: ReadonlyMap<string, string>,
): string {
  const { category, from, to, member, role } = filters
  const parts: string[] = []
  if (category) parts.push(category)
  if (from && to) parts.push(`${formatDay(from)} – ${formatDay(to)}`)
  else if (from) parts.push(`from ${formatDay(from)}`)
  else if (to) parts.push(`until ${formatDay(to)}`)
  if (member) {
    parts.push(`${ROLE_PHRASE[role]} ${memberNames.get(member) ?? 'a member'}`)
  }
  return parts.join(' · ')
}

export interface FilterChip {
  key: 'category' | 'from' | 'to' | 'member'
  /** What the filter is, e.g. "Food & Drink", "from Mar 1, 2024". */
  label: string
  /** The filters with this one removed. */
  without: DashboardFilters
}

/** One removable chip per active filter (member and role go together). */
export function filterChips(
  filters: DashboardFilters,
  memberNames: ReadonlyMap<string, string>,
): FilterChip[] {
  const { category, from, to, member, role } = filters
  const chips: FilterChip[] = []
  if (category) {
    chips.push({
      key: 'category',
      label: category,
      without: { ...filters, category: null },
    })
  }
  if (from) {
    chips.push({
      key: 'from',
      label: `from ${formatDay(from)}`,
      without: { ...filters, from: null },
    })
  }
  if (to) {
    chips.push({
      key: 'to',
      label: `until ${formatDay(to)}`,
      without: { ...filters, to: null },
    })
  }
  if (member) {
    chips.push({
      key: 'member',
      label: `${ROLE_PHRASE[role]} ${memberNames.get(member) ?? 'a member'}`,
      without: { ...filters, member: null, role: 'any' },
    })
  }
  return chips
}
