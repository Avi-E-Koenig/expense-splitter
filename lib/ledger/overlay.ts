/**
 * Optimistic edits and deletes (#11), as an overlay on the server's
 * snapshot: the list and the balances are always DERIVED from the
 * snapshot plus the pending mutations, never patched in place. Rolling a
 * change back is just dropping its mutation: the row and the balances
 * both return to the snapshot's, exactly.
 *
 * A mutation leaves once the snapshot has caught up with it: the server
 * returned the ledger revision its write produced, and the page's
 * snapshot is at or past that revision.
 */
import { debtsOf, sumDebts } from '@/lib/dashboard/activity-page'
import { applyFilters, type DashboardFilters } from '@/lib/dashboard/filters'
import {
  newestFirst,
  type ActivityItem,
  type Balance,
  type ExpenseItem,
} from '@/lib/dashboard/rows'
import type { Debt } from '@/lib/money/settle-types'

export type Mutation =
  | {
      kind: 'edit'
      /** The request id: one mutation per request. */
      key: string
      expenseId: string
      /**
       * The row as the edit leaves it, or null when it can't be rebuilt
       * (a restored retry whose split no longer allocates): the write is
       * still in flight (busy), but the row and balances stay the
       * snapshot's rather than show an impossible state.
       */
      next: ExpenseItem | null
      revision?: string
    }
  | {
      kind: 'delete-expense'
      key: string
      expenseId: string
      revision?: string
    }
  | {
      kind: 'delete-settlement'
      key: string
      settlementId: string
      revision?: string
    }

const targetOf = (m: Mutation) =>
  m.kind === 'delete-settlement'
    ? `settlement:${m.settlementId}`
    : `expense:${m.expenseId}`

const keyOf = (item: ActivityItem) => `${item.kind}:${item.id}`

/** The latest mutation per item wins (a second edit replaces the first). */
function latestByTarget(mutations: readonly Mutation[]) {
  const byTarget = new Map<string, Mutation>()
  for (const m of mutations) byTarget.set(targetOf(m), m)
  return byTarget
}

/** The list as it will be: edits replace their row, deletes remove it. */
export function overlayActivity(
  items: readonly ActivityItem[],
  mutations: readonly Mutation[],
): ActivityItem[] {
  if (mutations.length === 0) return [...items]
  const byTarget = latestByTarget(mutations)
  const out: ActivityItem[] = []
  for (const item of items) {
    const m = byTarget.get(keyOf(item))
    if (!m) out.push(item)
    else if (m.kind === 'edit') out.push(m.next ?? item)
  }
  return out
}

/**
 * The list a page shows: the WHOLE snapshot through the overlay, then the
 * page's filters, then the snapshot's order. An edit can move a row (a
 * new date) or take it out of the filtered results (a new category), so
 * overlaying an already-filtered list would be wrong.
 */
export function overlaidView(
  snapshot: readonly ActivityItem[],
  mutations: readonly Mutation[],
  filters: DashboardFilters,
): ActivityItem[] {
  return applyFilters(overlayActivity(snapshot, mutations), filters).sort(
    newestFirst,
  )
}

type Totals = Pick<Balance, 'paid' | 'owed' | 'settledOut' | 'settledIn'>

function addItem(
  totals: Map<string, Totals>,
  item: ActivityItem,
  sign: 1n | -1n,
) {
  const at = (id: string) => totals.get(id)
  if (item.kind === 'expense') {
    const payer = at(item.payerId)
    if (payer) payer.paid += sign * item.groupAmount
    for (const s of item.splits) {
      const t = at(s.memberId)
      if (t) t.owed += sign * s.owed
    }
  } else {
    const from = at(item.from)
    const to = at(item.to)
    if (from) from.settledOut += sign * item.groupAmount
    if (to) to.settledIn += sign * item.groupAmount
  }
}

/**
 * The balances as they will be: each mutated item's own contribution is
 * taken out (from the snapshot's version of it) and the edit's put in.
 * `snapshot` must be the UNFILTERED activity: balances are the group's.
 */
export function overlayBalances(
  balances: ReadonlyMap<string, Balance>,
  snapshot: readonly ActivityItem[],
  mutations: readonly Mutation[],
): Map<string, Balance> {
  if (mutations.length === 0) return new Map(balances)
  const totals = new Map<string, Totals>()
  for (const [id, b] of balances) {
    totals.set(id, {
      paid: b.paid,
      owed: b.owed,
      settledOut: b.settledOut,
      settledIn: b.settledIn,
    })
  }
  const byKey = new Map(snapshot.map((item) => [keyOf(item), item]))
  for (const [target, m] of latestByTarget(mutations)) {
    const original = byKey.get(target)
    // Not in the snapshot (deleted elsewhere already): nothing to undo.
    if (!original) continue
    if (m.kind === 'edit' && m.next === null) continue
    addItem(totals, original, -1n)
    if (m.kind === 'edit' && m.next) addItem(totals, m.next, 1n)
  }
  const out = new Map<string, Balance>()
  for (const [id, b] of balances) {
    const t = totals.get(id)!
    out.set(id, {
      memberId: b.memberId,
      ...t,
      net: t.paid - t.owed + t.settledOut - t.settledIn,
    })
  }
  return out
}

/**
 * The whole ledger's debts (activity-page.ts ledgerSummary) as they will
 * be: each mutated row's own debts taken out and the edit's put in, as
 * overlayBalances does for the nets. Every mutation is of a row the page
 * has loaded (`loaded`), so its original is there; one that isn't (gone
 * from the list since) changes nothing, as in overlayBalances.
 */
export function overlayDebts(
  debts: readonly Debt[],
  loaded: readonly ActivityItem[],
  mutations: readonly Mutation[],
): Debt[] {
  if (mutations.length === 0) return [...debts]
  const byKey = new Map(loaded.map((item) => [keyOf(item), item]))
  const changes: Debt[] = []
  for (const [target, m] of latestByTarget(mutations)) {
    const original = byKey.get(target)
    if (!original) continue
    if (m.kind === 'edit' && m.next === null) continue
    for (const d of debtsOf(original)) changes.push({ ...d, amount: -d.amount })
    if (m.kind === 'edit' && m.next) changes.push(...debtsOf(m.next))
  }
  // Each pair's sum keeps the original's share until it is taken out, so
  // none goes below zero; a zero pair changes nobody's debts.
  return sumDebts([...debts, ...changes]).filter((d) => d.amount !== 0n)
}

/** How many rows the whole ledger will hold: less the pending deletes. */
export function overlayCount(
  count: number,
  loaded: readonly ActivityItem[],
  mutations: readonly Mutation[],
): number {
  const keys = new Set(loaded.map(keyOf))
  let deleted = 0
  for (const [target, m] of latestByTarget(mutations)) {
    if (m.kind !== 'edit' && keys.has(target)) deleted++
  }
  return count - deleted
}

/** Whether the snapshot (at `revision`) already includes this write. */
export function caughtUp(m: Mutation, snapshotRevision: bigint | null) {
  return (
    m.revision !== undefined &&
    snapshotRevision !== null &&
    snapshotRevision >= BigInt(m.revision)
  )
}

/**
 * The expense as an edit will leave it, for the optimistic row: the
 * group's currency (the only one an edit takes until #12), its split type
 * and each member's input as the snapshot will hold them (`inputs`, by
 * member; none for equal), and the allocated shares.
 */
export function editedExpense(
  original: ExpenseItem,
  edit: {
    /** The group's currency: what the edit was entered in. */
    currency: ExpenseItem['currency']
    amount: bigint
    description: string
    payerId: string
    occurredOn: string
    category: ExpenseItem['category']
    notes: string | null
    splitType: ExpenseItem['splitType']
    inputs: Readonly<Record<string, string>>
    shares: readonly { memberId: string; minor: bigint }[]
  },
): ExpenseItem {
  return {
    ...original,
    description: edit.description,
    payerId: edit.payerId,
    occurredOn: edit.occurredOn,
    amount: edit.amount,
    currency: edit.currency,
    groupAmount: edit.amount,
    fxRate: '1',
    splitType: edit.splitType,
    notes: edit.notes,
    category: edit.category,
    splits: edit.shares.map((s) => ({
      expenseId: original.id,
      memberId: s.memberId,
      share: s.minor,
      owed: s.minor,
      inputValue:
        edit.splitType === 'equal' ? null : (edit.inputs[s.memberId] ?? null),
    })),
  }
}
