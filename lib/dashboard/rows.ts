/**
 * PostgREST rows → typed dashboard data.
 *
 * Every money column is selected with a ::text cast (queries.ts), so it
 * arrives as a JSON string and becomes a bigint here without ever being a
 * JS number: a bigint above 2^53 would lose digits in JSON.parse. A number
 * where text is expected means a select lost its cast, and is an error.
 *
 * Pure: no Supabase, no React. The page and the tests share it.
 */
import { parseCurrency, type CurrencyCode } from '@/lib/money/currencies'
import { snapshotVersion } from '@/lib/ledger/edit-contract'
import { parseMinor } from '@/lib/money/decimal'
export interface Group {
  id: string
  name: string
  description: string | null
  currency: CurrencyCode
  createdAt: string
}

export interface Member {
  id: string
  name: string
  color: string
  sortOrder: number
  removed: boolean
  /** This member is the signed-in user. */
  isYou: boolean
  /** The member belongs to an account (anyone's). */
  linked: boolean
  /** That account's id (#20: who confirmed a currency change). */
  userId?: string | null
  /** Their account was deleted (#28): the row is name-only for good. */
  accountDeleted: boolean
  /**
   * An email waits for its account to sign in (#19). The address itself
   * is never readable (docs/members-email.md, D3).
   */
  invitePending: boolean
}

/** One member's line of the group_balances view, in group minor units. */
export interface Balance {
  memberId: string
  paid: bigint
  owed: bigint
  settledOut: bigint
  settledIn: bigint
  /** Positive: others owe this member. */
  net: bigint
}

export interface Split {
  expenseId: string
  memberId: string
  /** Original currency. */
  share: bigint
  /** Group currency. */
  owed: bigint
  /**
   * The snapshot's input_value (#10): what was typed for an exact (major
   * units), percentage or shares split; null for equal. Absent from an
   * older snapshot.
   */
  inputValue?: string | null
}

export interface ExpenseItem {
  kind: 'expense'
  id: string
  description: string
  payerId: string
  occurredOn: string
  createdAt: string
  amount: bigint
  currency: CurrencyCode
  groupAmount: bigint
  /**
   * Exact decimal text: 1 currency = fxRate fxQuote. groupAmount is in the
   * CURRENT group currency (#20: composed after a rebase); fxQuote is the
   * group currency the row was saved against, which differs after one.
   */
  fxRate: string
  /** #20: the group currency at save time; absent from older reads. */
  fxQuote?: CurrencyCode
  /**
   * #20: the group's currency epoch at save time (0 before any rebase);
   * absent from older reads. A row from an earlier epoch is composed on
   * read even when fxQuote's code matches today's (a round trip).
   */
  fxEpoch?: number
  /**
   * Where the rate came from and how fresh it was when saved (#12).
   * Absent on an optimistic row (#11's overlay): no badge.
   */
  fx?: RowFx
  splitType: 'equal' | 'exact' | 'percentage' | 'shares'
  recurring: string | null
  notes: string | null
  category: { name: string; icon: string }
  splits: Split[]
  /** For optimistic edits (#11): the version an update or delete expects. */
  version: number
}

export interface SettlementItem {
  kind: 'settlement'
  id: string
  from: string
  to: string
  occurredOn: string
  createdAt: string
  amount: bigint
  currency: CurrencyCode
  groupAmount: bigint
  /** 1 currency = fxRate fxQuote (#12); absent from older reads. */
  fxRate?: string | null
  /** #20: the group currency at save time; absent from older reads. */
  fxQuote?: CurrencyCode
  fx?: RowFx
  note: string | null
}

/**
 * A row's rate provenance, as get_group_snapshot carries it (#12). The
 * stale flag is the one stored at save time (docs/fx.md §5), never
 * recomputed. Absent fields (an older read) mean unknown: no badge.
 */
export interface RowFx {
  source: 'market' | 'manual' | 'seed' | null
  /** The market snapshot's provider time, for a market rate. */
  providerTs: string | null
  staleAtSave: boolean
}

export type ActivityItem = ExpenseItem | SettlementItem

type Row = Record<string, unknown>

function fail(field: string): never {
  throw new Error(`Unexpected dashboard row: ${field}`)
}

function obj(value: unknown, field: string): Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(field)
  }
  return value as Row
}

function text(row: Row, field: string): string {
  const value = row[field]
  if (typeof value !== 'string') fail(field)
  return value
}

function optionalText(row: Row, field: string): string | null {
  const value = row[field]
  if (value === null) return null
  if (typeof value !== 'string') fail(field)
  return value
}

function flag(row: Row, field: string): boolean {
  const value = row[field]
  if (typeof value !== 'boolean') fail(field)
  return value
}

const FX_SOURCES = ['market', 'manual', 'seed'] as const

function rowFx(row: Row): RowFx {
  const source = 'fx_source' in row ? optionalText(row, 'fx_source') : null
  if (source !== null && !(FX_SOURCES as readonly string[]).includes(source)) {
    fail('fx_source')
  }
  const providerTs =
    'fx_provider_ts' in row ? optionalText(row, 'fx_provider_ts') : null
  if (providerTs !== null && Number.isNaN(Date.parse(providerTs))) {
    fail('fx_provider_ts')
  }
  return {
    source: source as RowFx['source'],
    providerTs,
    staleAtSave:
      'fx_stale_at_save' in row ? flag(row, 'fx_stale_at_save') : false,
  }
}

function int(row: Row, field: string): number {
  const value = row[field]
  if (!Number.isSafeInteger(value)) fail(field)
  return value as number
}

// A single transaction's amount vs. a sum: money's two range limits.
const amount = (row: Row, field: string) =>
  parseMinor(text(row, field), 'transaction')
const total = (row: Row, field: string) =>
  parseMinor(text(row, field), 'aggregate')
const currency = (row: Row, field: string) => parseCurrency(text(row, field))

/** A currency epoch: 0 to the 10-rebase cap. */
function epoch(row: Row, field: string): number {
  const v = row[field]
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 10) {
    fail(field)
  }
  return v
}

const SPLIT_TYPES = ['equal', 'exact', 'percentage', 'shares'] as const

export function parseGroupRow(value: unknown): Group {
  const row = obj(value, 'group')
  return {
    id: text(row, 'id'),
    name: text(row, 'name'),
    description: optionalText(row, 'description'),
    currency: currency(row, 'default_currency'),
    createdAt: text(row, 'created_at'),
  }
}

export function parseMemberRow(value: unknown, userId: string): Member {
  const row = obj(value, 'member')
  return {
    id: text(row, 'id'),
    name: text(row, 'display_name'),
    color: text(row, 'avatar_color'),
    sortOrder: int(row, 'sort_order'),
    removed: optionalText(row, 'removed_at') !== null,
    isYou: optionalText(row, 'user_id') === userId,
    linked: optionalText(row, 'user_id') !== null,
    userId: optionalText(row, 'user_id'),
    accountDeleted: flag(row, 'account_deleted'),
    invitePending: flag(row, 'invite_pending'),
  }
}

export function parseBalanceRow(value: unknown): Balance {
  const row = obj(value, 'balance')
  return {
    memberId: text(row, 'member_id'),
    paid: total(row, 'paid_minor'),
    owed: total(row, 'owed_minor'),
    settledOut: total(row, 'settled_out_minor'),
    settledIn: total(row, 'settled_in_minor'),
    net: total(row, 'net_minor'),
  }
}

export function parseSplitRow(value: unknown): Split {
  const row = obj(value, 'split')
  return {
    expenseId: text(row, 'expense_id'),
    memberId: text(row, 'member_id'),
    share: amount(row, 'share_minor'),
    owed: amount(row, 'owed_minor'),
    ...('input_value' in row && {
      inputValue: optionalText(row, 'input_value'),
    }),
  }
}

export function parseExpenseRow(value: unknown): ExpenseItem {
  const row = obj(value, 'expense')
  const splitType = text(row, 'split_type')
  if (!(SPLIT_TYPES as readonly string[]).includes(splitType))
    fail('split_type')
  const category = obj(row.category, 'category')
  return {
    kind: 'expense',
    id: text(row, 'id'),
    description: text(row, 'description'),
    payerId: text(row, 'payer_member_id'),
    occurredOn: text(row, 'occurred_on'),
    createdAt: text(row, 'created_at'),
    amount: amount(row, 'amount_minor'),
    currency: currency(row, 'currency'),
    groupAmount: amount(row, 'group_amount_minor'),
    fxRate: text(row, 'fx_rate'),
    ...('fx_quote_ccy' in row && { fxQuote: currency(row, 'fx_quote_ccy') }),
    ...('fx_epoch' in row && { fxEpoch: epoch(row, 'fx_epoch') }),
    fx: rowFx(row),
    splitType: splitType as ExpenseItem['splitType'],
    recurring: optionalText(row, 'recurring_badge'),
    notes: optionalText(row, 'notes'),
    category: { name: text(category, 'name'), icon: text(category, 'icon') },
    splits: [],
    version: snapshotVersion(row),
  }
}

export function parseSettlementRow(value: unknown): SettlementItem {
  const row = obj(value, 'settlement')
  return {
    kind: 'settlement',
    id: text(row, 'id'),
    from: text(row, 'from_member'),
    to: text(row, 'to_member'),
    occurredOn: text(row, 'occurred_on'),
    createdAt: text(row, 'created_at'),
    amount: amount(row, 'amount_minor'),
    currency: currency(row, 'currency'),
    groupAmount: amount(row, 'group_amount_minor'),
    fxRate: 'fx_rate' in row ? optionalText(row, 'fx_rate') : null,
    ...('fx_quote_ccy' in row && { fxQuote: currency(row, 'fx_quote_ccy') }),
    fx: rowFx(row),
    note: optionalText(row, 'note'),
  }
}

// Newest first. occurred_on is the date the user picked; created_at (the
// real time, kept by the seed) orders a day's entries; the id makes ties
// deterministic.
export function newestFirst(
  a: { occurredOn: string; createdAt: string; id: string },
  b: { occurredOn: string; createdAt: string; id: string },
): number {
  return (
    compare(b.occurredOn, a.occurredOn) ||
    compare(timestampMicros(b.createdAt), timestampMicros(a.createdAt)) ||
    compare(a.id, b.id)
  )
}

/**
 * A Postgres timestamptz ("2024-03-18T14:00:00.1231+00:00") as bigint
 * microseconds since the epoch. Date.parse keeps only milliseconds, so two
 * entries in the same millisecond would fall through to id order and
 * could read out of sequence.
 */
export function timestampMicros(value: string): bigint {
  const match = /^([^.]+?)(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value)
  const seconds = match ? Date.parse(match[1] + match[3]) : NaN
  if (!match || Number.isNaN(seconds)) fail('timestamp')
  const fraction = (match[2] ?? '').padEnd(6, '0').slice(0, 6)
  return BigInt(seconds) * 1000n + BigInt(fraction)
}

/** A three-way comparison: -1, 0 or 1 (0 for equal values). */
export function compare<T extends string | number | bigint>(
  a: T,
  b: T,
): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Expenses (with their splits) and settlements in one list, newest first.
 * Each expense's splits follow the members' order (sort_order, then id),
 * not whatever order the database returned them in.
 */
export function buildActivity(
  expenses: readonly ExpenseItem[],
  settlements: readonly SettlementItem[],
  splits: readonly Split[],
  members: readonly Member[],
): ActivityItem[] {
  const order = new Map(members.map((m) => [m.id, m.sortOrder]))
  const byExpense = new Map<string, Split[]>()
  for (const split of splits) {
    const list = byExpense.get(split.expenseId) ?? []
    list.push(split)
    byExpense.set(split.expenseId, list)
  }
  for (const list of byExpense.values()) {
    list.sort(
      (a, b) =>
        compare(
          order.get(a.memberId) ?? Number.MAX_SAFE_INTEGER,
          order.get(b.memberId) ?? Number.MAX_SAFE_INTEGER,
        ) || compare(a.memberId, b.memberId),
    )
  }
  const items: ActivityItem[] = [
    ...expenses.map((e) => ({ ...e, splits: byExpense.get(e.id) ?? [] })),
    ...settlements,
  ]
  return items.sort(newestFirst)
}

/** The group's balances don't add up: shown as such, never as zeros. */
export class LedgerError extends Error {
  constructor(detail: string) {
    super(`Inconsistent ledger: ${detail}`)
    this.name = 'LedgerError'
  }
}

/**
 * Each member's balance, checked: exactly one row per member, none for
 * anyone else, and nets that sum to zero (the view's invariant). A gap is
 * an error, not a zero balance: a missing row must never read as
 * "settled up".
 */
export function balancesByMember(
  members: readonly Member[],
  balances: readonly Balance[],
): Map<string, Balance> {
  const ids = new Set(members.map((m) => m.id))
  const byMember = new Map<string, Balance>()
  let sum = 0n
  for (const b of balances) {
    if (!ids.has(b.memberId)) throw new LedgerError('balance for a non-member')
    if (byMember.has(b.memberId)) throw new LedgerError('duplicate balance')
    byMember.set(b.memberId, b)
    sum += b.net
  }
  if (byMember.size !== ids.size) throw new LedgerError('missing balance')
  if (sum !== 0n) throw new LedgerError('balances do not sum to zero')
  return byMember
}

/**
 * The group list's order: newest group first, id breaking ties. For a
 * fresh guest that puts Trip to Japan (the newest sample) on top.
 */
export function sortGroups<T extends { id: string; createdAt: string }>(
  groups: readonly T[],
): T[] {
  return [...groups].sort(
    (a, b) =>
      compare(timestampMicros(b.createdAt), timestampMicros(a.createdAt)) ||
      compare(a.id, b.id),
  )
}
