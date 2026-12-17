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
import { allocate } from '@/lib/money/allocate'
import { AllocationError } from '@/lib/money/types'
import { isCurrencyCode } from '@/lib/money/currencies'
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
 * The expense as an edit will leave it, for the optimistic row: its
 * currency and amount, the amount in the group currency with its rate
 * (#165: the rate it will be saved at; identity for the group's own
 * currency), its split type and each member's input as the snapshot will
 * hold them (`inputs`, by member; none for equal), and the allocated
 * shares with what each owes in the group currency.
 */
export function editedExpense(
  original: ExpenseItem,
  edit: {
    /** What the edit was entered in. */
    currency: ExpenseItem['currency']
    amount: bigint
    /** The amount in the group currency, at `fx.rate`. */
    groupAmount: bigint
    /**
     * The rate (1 currency = rate quote) and where it comes from. `keep`:
     * the saved rate stays (its provenance with it); otherwise its source
     * is unknown until the server answers (no badge meanwhile).
     */
    fx: {
      rate: string
      quote: ExpenseItem['currency']
      /** The epoch the rate is against (#20). */
      epoch?: number
      keep: boolean
    }
    description: string
    payerId: string
    occurredOn: string
    category: ExpenseItem['category']
    notes: string | null
    splitType: ExpenseItem['splitType']
    inputs: Readonly<Record<string, string>>
    shares: readonly { memberId: string; minor: bigint; owed: bigint }[]
  },
): ExpenseItem {
  const { fx: _fx, ...rest } = original
  void _fx
  return {
    ...rest,
    ...(edit.fx.keep && original.fx && { fx: original.fx }),
    description: edit.description,
    payerId: edit.payerId,
    occurredOn: edit.occurredOn,
    amount: edit.amount,
    currency: edit.currency,
    groupAmount: edit.groupAmount,
    fxRate: edit.fx.rate,
    fxQuote: edit.fx.quote,
    ...(edit.fx.epoch !== undefined && { fxEpoch: edit.fx.epoch }),
    splitType: edit.splitType,
    notes: edit.notes,
    category: edit.category,
    splits: edit.shares.map((s) => ({
      expenseId: original.id,
      memberId: s.memberId,
      share: s.minor,
      owed: s.owed,
      inputValue:
        edit.splitType === 'equal' ? null : (edit.inputs[s.memberId] ?? null),
    })),
  }
}

/** What confirmedExpense reads of update_expense's answer. */
export interface ConfirmedEdit {
  currency: string
  amount_minor: string
  group_amount_minor: string
  fx_rate?: string
  fx_source?: 'market' | 'manual' | 'seed'
  fx_provider_ts?: string | null
  fx_stale_at_save?: boolean
  fx_quote_ccy?: string
  fx_epoch?: number
  effective_group_amount_minor?: string
  shares: { member_id: string; share_minor: string; owed_minor: string }[]
}

/**
 * The row as update_expense saved it (#165), from its answer: the rate,
 * its provenance, quote currency and epoch, the amount in today's group
 * currency and every share and debt. It replaces the optimistic row (built
 * from the form's preview) until the snapshot catches up, so reopening the
 * editor starts from what was saved. null when the answer can't rebuild
 * it (an older database without the #20 fields, a share list that doesn't
 * match): the expense then stays busy until the snapshot has it.
 *
 * Debts in today's currency: as saved at today's epoch; for a row kept at
 * an earlier epoch, the composed total allocated by the stored debts
 * (largest remainder, the payer, sort order, id), as the read does
 * (docs/fx.md §9 Zero-sum).
 */
export function confirmedExpense(
  next: ExpenseItem | null,
  result: ConfirmedEdit,
  group: {
    currency: ExpenseItem['currency']
    epoch: number
    order: (memberId: string) => number
  },
): ExpenseItem | null {
  if (!next) return null
  const {
    fx_rate: rate,
    fx_source: source,
    fx_quote_ccy: quote,
    fx_epoch: epoch,
    effective_group_amount_minor: effective,
  } = result
  if (
    rate === undefined ||
    source === undefined ||
    quote === undefined ||
    epoch === undefined ||
    effective === undefined ||
    !isCurrencyCode(result.currency) ||
    !isCurrencyCode(quote)
  ) {
    return null
  }
  const byMember = new Map(result.shares.map((s) => [s.member_id, s]))
  if (
    byMember.size !== next.splits.length ||
    !next.splits.every((s) => byMember.has(s.memberId))
  ) {
    return null
  }
  const total = BigInt(effective)
  let owed: Map<string, bigint>
  if (epoch === group.epoch) {
    owed = new Map(
      result.shares.map((s) => [s.member_id, BigInt(s.owed_minor)]),
    )
  } else if (total === 0n) {
    owed = new Map(result.shares.map((s) => [s.member_id, 0n]))
  } else {
    try {
      owed = allocate(
        total,
        result.shares.map((s) => ({
          id: s.member_id,
          order: group.order(s.member_id),
          weight: BigInt(s.owed_minor),
        })),
        next.payerId,
      )
    } catch (error) {
      if (error instanceof AllocationError) return null
      throw error
    }
  }
  return {
    ...next,
    currency: result.currency,
    amount: BigInt(result.amount_minor),
    groupAmount: total,
    fxRate: rate,
    fxQuote: quote,
    fxEpoch: epoch,
    fx: {
      source,
      providerTs: result.fx_provider_ts ?? null,
      staleAtSave: result.fx_stale_at_save ?? false,
    },
    splits: next.splits.map((s) => {
      const saved = byMember.get(s.memberId)!
      return {
        ...s,
        share: BigInt(saved.share_minor),
        owed: owed.get(s.memberId) ?? 0n,
      }
    }),
  }
}
