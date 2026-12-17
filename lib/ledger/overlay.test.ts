// @vitest-environment node
import fc from 'fast-check'
import { DEFAULT_FILTERS } from '@/lib/dashboard/filters'
import type {
  ActivityItem,
  Balance,
  ExpenseItem,
  SettlementItem,
} from '@/lib/dashboard/rows'
import {
  caughtUp,
  confirmedExpense,
  editedExpense,
  overlayActivity,
  overlayBalances,
  overlaidView,
  overlayCount,
  overlayDebts,
  type Mutation,
} from './overlay'
import { ledgerSummary } from '@/lib/dashboard/activity-page'

const A = 'a'
const B = 'b'
const C = 'c'

function expense(
  id: string,
  payerId: string,
  owed: Record<string, bigint>,
): ExpenseItem {
  const total = Object.values(owed).reduce((s, v) => s + v, 0n)
  return {
    kind: 'expense',
    id,
    description: id,
    payerId,
    occurredOn: '2024-03-10',
    createdAt: '2024-03-10T10:00:00Z',
    amount: total,
    currency: 'USD',
    groupAmount: total,
    fxRate: '1',
    splitType: 'equal',
    recurring: null,
    notes: null,
    category: { name: 'Food & Drink', icon: 'utensils' },
    splits: Object.entries(owed).map(([memberId, v]) => ({
      expenseId: id,
      memberId,
      share: v,
      owed: v,
    })),
    version: 1,
  }
}

const settlement = (
  id: string,
  from: string,
  to: string,
  amount: bigint,
): SettlementItem => ({
  kind: 'settlement',
  id,
  from,
  to,
  occurredOn: '2024-03-11',
  createdAt: '2024-03-11T10:00:00Z',
  amount,
  currency: 'USD',
  groupAmount: amount,
  note: null,
})

/** The balances the server would compute for these items. */
function balancesOf(items: readonly ActivityItem[]): Map<string, Balance> {
  const out = new Map<string, Balance>()
  for (const id of [A, B, C]) {
    out.set(id, {
      memberId: id,
      paid: 0n,
      owed: 0n,
      settledOut: 0n,
      settledIn: 0n,
      net: 0n,
    })
  }
  for (const item of items) {
    if (item.kind === 'expense') {
      out.get(item.payerId)!.paid += item.groupAmount
      for (const s of item.splits) out.get(s.memberId)!.owed += s.owed
    } else {
      out.get(item.from)!.settledOut += item.groupAmount
      out.get(item.to)!.settledIn += item.groupAmount
    }
  }
  for (const b of out.values()) {
    b.net = b.paid - b.owed + b.settledOut - b.settledIn
  }
  return out
}

const dinner = expense('dinner', A, { a: 300n, b: 300n, c: 300n })
const taxi = expense('taxi', B, { a: 50n, b: 50n })
const payback = settlement('payback', B, A, 200n)
const snapshot: ActivityItem[] = [dinner, taxi, payback]
const balances = balancesOf(snapshot)

describe('overlayActivity', () => {
  it('replaces an edited row and drops deleted ones, keeping order', () => {
    const next = { ...dinner, description: 'Dinner (fixed)' }
    const got = overlayActivity(snapshot, [
      { kind: 'edit', key: 'r1', expenseId: 'dinner', next },
      { kind: 'delete-settlement', key: 'r2', settlementId: 'payback' },
    ])
    expect(got).toEqual([next, taxi])
  })

  it('lets a later mutation of the same item win', () => {
    const next = { ...taxi, description: 'Cab' }
    expect(
      overlayActivity(snapshot, [
        { kind: 'edit', key: 'r1', expenseId: 'taxi', next },
        { kind: 'delete-expense', key: 'r2', expenseId: 'taxi' },
      ]).map((i) => i.id),
    ).toEqual(['dinner', 'payback'])
  })

  it('is the snapshot with no mutations', () => {
    expect(overlayActivity(snapshot, [])).toEqual(snapshot)
  })
})

describe('overlaidView', () => {
  const at = (item: ExpenseItem, occurredOn: string): ExpenseItem => ({
    ...item,
    occurredOn,
  })
  const older = at(expense('older', A, { a: 10n }), '2024-03-01')
  const newer = at(expense('newer', A, { a: 10n }), '2024-03-20')
  const edit = (next: ExpenseItem): Mutation => ({
    kind: 'edit',
    key: 'k',
    expenseId: next.id,
    next,
  })

  it('re-sorts an edit that moves a row to another date', () => {
    const view = overlaidView(
      [newer, older],
      [edit(at(older, '2024-03-30'))],
      DEFAULT_FILTERS,
    )
    expect(view.map((i) => i.id)).toEqual(['older', 'newer'])
  })

  it('filters after the overlay: an edit leaves or enters the results', () => {
    const food = { ...DEFAULT_FILTERS, category: 'Food & Drink' }
    const gear = { ...older, category: { name: 'Gear', icon: 'x' } }
    expect(
      overlaidView([newer, older], [edit(gear)], food).map((i) => i.id),
    ).toEqual(['newer'])
    const intoFood = { ...gear, category: newer.category }
    expect(
      overlaidView([newer, gear], [edit(intoFood)], food).map((i) => i.id),
    ).toEqual(['newer', 'older'])
  })
})

describe('overlayBalances', () => {
  it('matches what the server will compute after a delete', () => {
    const got = overlayBalances(balances, snapshot, [
      { kind: 'delete-expense', key: 'r', expenseId: 'dinner' },
    ])
    expect(got).toEqual(balancesOf([taxi, payback]))
  })

  it('matches after a settlement delete', () => {
    const got = overlayBalances(balances, snapshot, [
      { kind: 'delete-settlement', key: 'r', settlementId: 'payback' },
    ])
    expect(got).toEqual(balancesOf([dinner, taxi]))
  })

  it('matches after an edit (new payer, amount and participants)', () => {
    const next = expense('dinner', C, { b: 500n, c: 500n })
    const got = overlayBalances(balances, snapshot, [
      { kind: 'edit', key: 'r', expenseId: 'dinner', next },
    ])
    expect(got).toEqual(balancesOf([next, taxi, payback]))
  })

  it('an edit it cannot rebuild (next: null) changes neither rows nor balances', () => {
    const held: Mutation[] = [
      { kind: 'edit', key: 'r', expenseId: 'dinner', next: null },
    ]
    expect(overlayBalances(balances, snapshot, held)).toEqual(balances)
    expect(overlayActivity(snapshot, held)).toEqual(snapshot)
  })

  it('rolls back exactly: dropping the mutation gives the snapshot back', () => {
    const mutations: Mutation[] = [
      { kind: 'delete-expense', key: 'r', expenseId: 'taxi' },
    ]
    const optimistic = overlayBalances(balances, snapshot, mutations)
    expect(optimistic).not.toEqual(balances)
    expect(overlayBalances(balances, snapshot, [])).toEqual(balances)
  })

  it('ignores a mutation whose item the snapshot no longer has', () => {
    expect(
      overlayBalances(balances, snapshot, [
        { kind: 'delete-expense', key: 'r', expenseId: 'gone' },
      ]),
    ).toEqual(balances)
  })

  it('agrees with a full recompute for any set of deletes (property)', () => {
    fc.assert(
      fc.property(fc.subarray(snapshot), (removed) => {
        const mutations: Mutation[] = removed.map((item) =>
          item.kind === 'expense'
            ? { kind: 'delete-expense', key: item.id, expenseId: item.id }
            : {
                kind: 'delete-settlement',
                key: item.id,
                settlementId: item.id,
              },
        )
        const kept = snapshot.filter((i) => !removed.includes(i))
        const got = overlayBalances(balances, snapshot, mutations)
        expect(got).toEqual(balancesOf(kept))
        expect([...got.values()].reduce((s, b) => s + b.net, 0n)).toBe(0n)
      }),
    )
  })
})

describe('overlayDebts and overlayCount (#166: the page has only some rows)', () => {
  // The server summarises the whole ledger; the page loaded `snapshot`
  // only. `unloaded` is a row it never saw.
  const unloaded = expense('unloaded', B, { a: 700n, b: 700n })
  const ledger = ledgerSummary([...snapshot, unloaded])
  const deleteOf = (item: ActivityItem): Mutation =>
    item.kind === 'expense'
      ? { kind: 'delete-expense', key: item.id, expenseId: item.id }
      : { kind: 'delete-settlement', key: item.id, settlementId: item.id }

  it('is the server summary with no mutations', () => {
    expect(overlayDebts(ledger.debts, snapshot, [])).toEqual(ledger.debts)
    expect(overlayCount(ledger.count, snapshot, [])).toBe(4)
  })

  it('matches a summary of the whole ledger after any deletes and an edit of loaded rows (property)', () => {
    const next = expense('dinner', C, { b: 500n, c: 900n })
    fc.assert(
      fc.property(fc.subarray(snapshot), fc.boolean(), (removed, edited) => {
        const mutations = removed.map(deleteOf)
        if (edited && !removed.includes(dinner)) {
          mutations.push({ kind: 'edit', key: 'e', expenseId: 'dinner', next })
        }
        const after = [...snapshot, unloaded]
          .filter((i) => !removed.includes(i))
          .map((i) =>
            edited && !removed.includes(dinner) && i === dinner ? next : i,
          )
        const want = ledgerSummary(after)
        expect(overlayDebts(ledger.debts, snapshot, mutations)).toEqual(
          want.debts.filter((d) => d.amount !== 0n),
        )
        expect(overlayCount(ledger.count, snapshot, mutations)).toBe(want.count)
      }),
    )
  })

  it('ignores a mutation of a row the page has not loaded', () => {
    const m = [deleteOf(unloaded)]
    expect(overlayDebts(ledger.debts, snapshot, m)).toEqual(ledger.debts)
    expect(overlayCount(ledger.count, snapshot, m)).toBe(ledger.count)
  })

  it('an edit it cannot rebuild (next: null) changes nothing', () => {
    const m: Mutation[] = [
      { kind: 'edit', key: 'r', expenseId: 'dinner', next: null },
    ]
    expect(overlayDebts(ledger.debts, snapshot, m)).toEqual(ledger.debts)
    expect(overlayCount(ledger.count, snapshot, m)).toBe(ledger.count)
  })
})

describe('caughtUp', () => {
  const m: Mutation = {
    kind: 'delete-expense',
    key: 'r',
    expenseId: 'x',
    revision: '10',
  }
  it('is true once the snapshot reaches the write’s revision', () => {
    expect(caughtUp(m, 9n)).toBe(false)
    expect(caughtUp(m, 10n)).toBe(true)
    expect(caughtUp(m, 11n)).toBe(true)
  })
  it('is false while the write has no answer', () => {
    expect(caughtUp({ ...m, revision: undefined }, 99n)).toBe(false)
  })
})

describe('editedExpense', () => {
  it('builds the row the edit will produce, in the group currency', () => {
    const foreign: ExpenseItem = {
      ...dinner,
      currency: 'JPY',
      amount: 9000n,
      fxRate: '0.0067',
    }
    const got = editedExpense(foreign, {
      currency: 'USD',
      amount: 1200n,
      groupAmount: 1200n,
      fx: { rate: '1', quote: 'USD', keep: false },
      description: 'Dinner',
      payerId: B,
      occurredOn: '2024-03-12',
      category: { name: 'Groceries', icon: 'shopping-cart' },
      notes: 'fixed',
      splitType: 'equal',
      inputs: {},
      shares: [
        { memberId: A, minor: 600n, owed: 600n },
        { memberId: B, minor: 600n, owed: 600n },
      ],
    })
    expect(got).toMatchObject({
      id: 'dinner',
      currency: 'USD',
      amount: 1200n,
      groupAmount: 1200n,
      fxRate: '1',
      payerId: B,
      notes: 'fixed',
      version: 1,
    })
    expect(got.splits).toEqual([
      {
        expenseId: 'dinner',
        memberId: A,
        share: 600n,
        owed: 600n,
        inputValue: null,
      },
      {
        expenseId: 'dinner',
        memberId: B,
        share: 600n,
        owed: 600n,
        inputValue: null,
      },
    ])
    expect(got.splitType).toBe('equal')
  })

  it('keeps a non-equal split type and each member input', () => {
    const got = editedExpense(dinner, {
      currency: 'USD',
      amount: 1000n,
      groupAmount: 1000n,
      fx: { rate: '1', quote: 'USD', keep: false },
      description: 'Dinner',
      payerId: A,
      occurredOn: '2024-03-10',
      category: dinner.category,
      notes: null,
      splitType: 'exact',
      inputs: { [A]: '7.00', [B]: '3.00' },
      shares: [
        { memberId: A, minor: 700n, owed: 700n },
        { memberId: B, minor: 300n, owed: 300n },
      ],
    })
    expect(got.splitType).toBe('exact')
    expect(got.splits.map((s) => [s.memberId, s.inputValue])).toEqual([
      [A, '7.00'],
      [B, '3.00'],
    ])
  })

  it('a foreign edit (#165): the converted amount, owed shares and rate; provenance only when kept', () => {
    const saved: ExpenseItem = {
      ...dinner,
      fx: { source: 'manual', providerTs: null, staleAtSave: false },
    }
    const edit = {
      currency: 'EUR' as const,
      amount: 1000n,
      groupAmount: 1250n,
      description: 'Dinner',
      payerId: A,
      occurredOn: '2024-03-10',
      category: dinner.category,
      notes: null,
      splitType: 'equal' as const,
      inputs: {},
      shares: [
        { memberId: A, minor: 500n, owed: 625n },
        { memberId: B, minor: 500n, owed: 625n },
      ],
    }
    const kept = editedExpense(saved, {
      ...edit,
      fx: { rate: '1.25', quote: 'USD', keep: true },
    })
    expect(kept).toMatchObject({
      currency: 'EUR',
      amount: 1000n,
      groupAmount: 1250n,
      fxRate: '1.25',
      fxQuote: 'USD',
      fx: saved.fx,
    })
    expect(kept.splits.map((s) => [s.share, s.owed])).toEqual([
      [500n, 625n],
      [500n, 625n],
    ])
    const fresh = editedExpense(saved, {
      ...edit,
      fx: { rate: '1.25', quote: 'USD', keep: false },
    })
    expect(fresh.fx).toBeUndefined()
  })
})

describe('confirmedExpense (#173 D)', () => {
  const X = '00000000-0000-4000-8000-000000000001'
  const Y = '00000000-0000-4000-8000-000000000002'
  const Z = '00000000-0000-4000-8000-000000000003'
  const preview = { ...expense('e', X, { [X]: 1n, [Y]: 1n, [Z]: 1n }) }
  const group = (epoch: number) => ({
    currency: 'USD' as const,
    epoch,
    order: (id: string) => [X, Y, Z].indexOf(id),
  })
  const answer = {
    currency: 'EUR',
    amount_minor: '1000',
    group_amount_minor: '1250',
    fx_rate: '1.25',
    fx_source: 'market' as const,
    fx_provider_ts: '2026-12-17T00:00:00Z',
    fx_stale_at_save: true,
    fx_quote_ccy: 'USD',
    fx_epoch: 0,
    effective_group_amount_minor: '1250',
    shares: [
      { member_id: X, share_minor: '334', owed_minor: '417' },
      { member_id: Y, share_minor: '333', owed_minor: '417' },
      { member_id: Z, share_minor: '333', owed_minor: '416' },
    ],
  }

  it('takes the rate, provenance, amounts and debts from the answer, not the preview', () => {
    expect(confirmedExpense(preview, answer, group(0))).toMatchObject({
      currency: 'EUR',
      amount: 1000n,
      groupAmount: 1250n,
      fxRate: '1.25',
      fxQuote: 'USD',
      fxEpoch: 0,
      fx: {
        source: 'market',
        providerTs: '2026-12-17T00:00:00Z',
        staleAtSave: true,
      },
      splits: [
        { memberId: X, share: 334n, owed: 417n },
        { memberId: Y, share: 333n, owed: 417n },
        { memberId: Z, share: 333n, owed: 416n },
      ],
    })
  })

  it('kept at an earlier epoch: the composed total over the stored debts, payer first', () => {
    // 1250 × 0.5 × 2.5 = 1562.5 → 1562 (the server's round, once).
    const row = confirmedExpense(
      preview,
      { ...answer, effective_group_amount_minor: '1562' },
      group(2),
    )!
    expect(row.groupAmount).toBe(1562n)
    // 1562 × 417/1250 = 521.08…, × 416/1250 = 519.83…: the leftover cent
    // goes to the larger remainder (Z).
    expect(row.splits.map((s) => s.owed)).toEqual([521n, 521n, 520n])
    expect(row.splits.reduce((a, s) => a + s.owed, 0n)).toBe(1562n)
  })

  it('null when the answer can’t rebuild it: an older database, a mismatched share list', () => {
    const older = { ...answer, fx_epoch: undefined }
    expect(confirmedExpense(preview, older, group(0))).toBeNull()
    expect(
      confirmedExpense(
        preview,
        { ...answer, shares: answer.shares.slice(1) },
        group(0),
      ),
    ).toBeNull()
    expect(confirmedExpense(null, answer, group(0))).toBeNull()
  })
})
