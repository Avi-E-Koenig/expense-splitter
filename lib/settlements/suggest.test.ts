// @vitest-environment node
import fc from 'fast-check'
import type {
  ActivityItem,
  ExpenseItem,
  SettlementItem,
} from '@/lib/dashboard/rows'
import { ledgerSummary } from '@/lib/dashboard/activity-page'
import { MAX_ABS_AMOUNT_MINOR } from '@/lib/money/decimal'
import { settleCap } from './draft'
import {
  comparison,
  ledgerEdges,
  settlePlan,
  smallBalanceThreshold,
  type PlanMember,
} from './suggest'
import type { FxQuote } from '@/lib/fx/quote'
import type { SettleContext } from './types'

/** The whole ledger, as the page's summary carries it (#166). */
const ledgerOf = (activity: readonly ActivityItem[]) => ({
  debts: ledgerEdges(activity),
  count: activity.length,
})

const U = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function expense(
  n: number,
  payerId: string,
  owed: Record<string, bigint>,
): ExpenseItem {
  const total = Object.values(owed).reduce((a, b) => a + b, 0n)
  return {
    kind: 'expense',
    id: U(100 + n),
    description: `e${n}`,
    payerId,
    occurredOn: '2024-03-10',
    createdAt: '2024-03-10T10:00:00Z',
    amount: total,
    currency: 'USD',
    groupAmount: total,
    fxRate: '1',
    splitType: 'equal',
    version: 1,
    recurring: null,
    notes: null,
    category: { name: 'Other', icon: 'x' },
    splits: Object.entries(owed).map(([memberId, v]) => ({
      expenseId: U(100 + n),
      memberId,
      share: v,
      owed: v,
    })),
  }
}

const payment = (
  n: number,
  from: string,
  to: string,
  amount: bigint,
): SettlementItem => ({
  kind: 'settlement',
  id: U(200 + n),
  from,
  to,
  occurredOn: '2024-03-11',
  createdAt: '2024-03-11T10:00:00Z',
  amount,
  currency: 'USD',
  groupAmount: amount,
  note: null,
})

/** Nets from the activity, as the server's balances would have them. */
function netsOf(ids: string[], activity: ActivityItem[]): PlanMember[] {
  const net = new Map(ids.map((id) => [id, 0n]))
  for (const e of ledgerEdges(activity)) {
    net.set(e.from, net.get(e.from)! - e.amount)
    net.set(e.to, net.get(e.to)! + e.amount)
  }
  return ids.map((id, order) => ({ id, order, net: net.get(id)! }))
}

const [A, B, C, D] = [U(1), U(2), U(3), U(4)]

const NOW = new Date('2026-12-17T12:00:00Z')
const USD_THRESHOLD = smallBalanceThreshold('USD', null, NOW)

/** fx_pair('USD', X) as parsed: updated 2 h ago, next update in 22 h. */
const freshPair = (rate: string): FxQuote => ({
  rate,
  providerUpdatedAt: new Date('2026-12-17T10:00:00Z'),
  nextUpdateAt: new Date('2026-12-18T10:00:00Z'),
})
/** The same answer two days later: past next update + the 3 h grace. */
const STALE_NOW = new Date('2026-12-19T12:00:00Z')

describe('smallBalanceThreshold (#123)', () => {
  it('is 1 USD (100 cents) in a USD group, with or without a pair', () => {
    expect(USD_THRESHOLD).toBe(100n)
    expect(smallBalanceThreshold('USD', freshPair('1'), STALE_NOW)).toBe(100n)
  })

  it('is 1 USD in the group currency’s minor units, rounded up, from a fresh pair', () => {
    // A whole amount is under the exact USD-1 equivalent exactly when it is
    // under its ceiling: €0.85 < €0.8543, €0.86 isn't.
    expect(smallBalanceThreshold('EUR', freshPair('0.8543'), NOW)).toBe(86n)
    expect(smallBalanceThreshold('EUR', freshPair('0.85'), NOW)).toBe(85n)
    expect(smallBalanceThreshold('JPY', freshPair('149.123'), NOW)).toBe(150n)
    expect(smallBalanceThreshold('KWD', freshPair('0.3071'), NOW)).toBe(308n)
    expect(smallBalanceThreshold('EUR', freshPair('0.000000000001'), NOW)).toBe(
      1n,
    )
    expect(smallBalanceThreshold('KWD', freshPair('1000000000'), NOW)).toBe(
      1_000_000_000_000n,
    )
  })

  it('is null (every balance shows) when the pair is stale or missing', () => {
    expect(
      smallBalanceThreshold('EUR', freshPair('0.85'), STALE_NOW),
    ).toBeNull()
    expect(smallBalanceThreshold('EUR', null, NOW)).toBeNull()
    // A provider time ahead of our clock is never fresh (lib/fx/policy.ts).
    expect(
      smallBalanceThreshold(
        'EUR',
        {
          rate: '0.85',
          providerUpdatedAt: new Date('2026-12-17T13:00:00Z'),
          nextUpdateAt: new Date('2026-12-18T13:00:00Z'),
        },
        NOW,
      ),
    ).toBeNull()
  })

  it('splits a EUR group’s balances at its threshold', () => {
    const activity = [expense(1, A, { [B]: 85n }), expense(2, A, { [C]: 86n })]
    const threshold = smallBalanceThreshold('EUR', freshPair('0.8543'), NOW)
    const plan = settlePlan(
      netsOf([A, B, C], activity),
      ledgerOf(activity),
      threshold,
    )!
    expect(plan.suggestions).toEqual([
      { from: C, to: A, amount: 86n, payments: 1 },
    ])
    expect(plan.small).toEqual([{ from: B, to: A, amount: 85n, payments: 1 }])
  })
})

describe('settlePlan', () => {
  it('suggests the payments that square everyone, biggest first', () => {
    const activity = [
      expense(1, A, { [A]: 3000n, [B]: 3000n, [C]: 3000n }),
      expense(2, B, { [B]: 1000n, [C]: 1000n }),
    ]
    const plan = settlePlan(
      netsOf([A, B, C], activity),
      ledgerOf(activity),
      USD_THRESHOLD,
    )!
    // A +6000, B −2000+... = B: paid 2000, owes 4000 → −2000; C −4000.
    expect(plan.suggestions).toEqual([
      { from: C, to: A, amount: 4000n, payments: 1 },
      { from: B, to: A, amount: 2000n, payments: 1 },
    ])
    expect(plan.small).toEqual([])
    expect(plan.settled).toBe(false)
  })

  it('a payment under $1 in a USD group is a small balance, not a suggestion', () => {
    const activity = [
      expense(1, A, { [A]: 50n, [B]: 50n }),
      expense(2, A, { [C]: 500n }),
    ]
    const plan = settlePlan(
      netsOf([A, B, C], activity),
      ledgerOf(activity),
      USD_THRESHOLD,
    )!
    expect(plan.suggestions).toEqual([
      { from: C, to: A, amount: 500n, payments: 1 },
    ])
    expect(plan.small).toEqual([{ from: B, to: A, amount: 50n, payments: 1 }])
  })

  it('shows every balance where there is no fresh rate for a threshold', () => {
    const activity = [expense(1, A, { [A]: 50n, [B]: 50n })]
    const plan = settlePlan(netsOf([A, B], activity), ledgerOf(activity), null)!
    expect(plan.suggestions).toHaveLength(1)
    expect(plan.small).toEqual([])
  })

  it('a balance past one transaction takes several payments', () => {
    const big = MAX_ABS_AMOUNT_MINOR * 2n + 1n
    const members = [
      { id: A, order: 0, net: big },
      { id: B, order: 1, net: -big },
    ]
    expect(
      settlePlan(members, ledgerOf([]), USD_THRESHOLD)!.suggestions,
    ).toEqual([{ from: B, to: A, amount: big, payments: 3 }])
  })

  it('settled only with activity and every net 0', () => {
    const square = [expense(1, A, { [A]: 100n }), payment(1, B, A, 0n)]
    expect(
      settlePlan(netsOf([A, B], square), ledgerOf(square), USD_THRESHOLD)!
        .settled,
    ).toBe(true)
    expect(
      settlePlan(netsOf([A, B], []), ledgerOf([]), USD_THRESHOLD)!.settled,
    ).toBe(false)
  })

  it("is null when the numbers don't reconcile", () => {
    const members = [
      { id: A, order: 0, net: 10n },
      { id: B, order: 1, net: -9n },
    ]
    expect(settlePlan(members, ledgerOf([]), USD_THRESHOLD)).toBeNull()
  })
})

describe('comparison', () => {
  it('claims fewer payments only when there are', () => {
    // A cycle-free chain: C owes B, B owes A → 2 direct; greedy: C pays A.
    const chain = [expense(1, A, { [B]: 1000n }), expense(2, B, { [C]: 1000n })]
    const p1 = settlePlan(
      netsOf([A, B, C], chain),
      ledgerOf(chain),
      USD_THRESHOLD,
    )!
    expect(comparison(p1)).toEqual({ direct: 2, planned: 1, fewer: true })
    // One debt each way already: nothing to gain.
    const one = [expense(1, A, { [B]: 1000n })]
    const p2 = settlePlan(netsOf([A, B], one), ledgerOf(one), USD_THRESHOLD)!
    expect(comparison(p2)).toEqual({ direct: 1, planned: 1, fewer: false })
  })
})

describe('comparison counts payments, not debts', () => {
  it('two debtors × two creditors at 60% of the limit: no fewer payments', () => {
    const big = (MAX_ABS_AMOUNT_MINOR * 6n) / 10n
    // C1, C2 paid; D1, D2 each owe each of them `big`: 4 direct debts.
    const activity = [
      expense(1, C, { [A]: big }),
      expense(2, C, { [B]: big }),
      expense(3, D, { [A]: big }),
      expense(4, D, { [B]: big }),
    ]
    const plan = settlePlan(
      netsOf([A, B, C, D], activity),
      ledgerOf(activity),
      USD_THRESHOLD,
    )!
    expect(plan.direct).toHaveLength(4)
    // Simplified: 2 debts of 1.2× the limit, each 2 payments.
    expect([...plan.suggestions, ...plan.small]).toHaveLength(2)
    expect(plan.suggestions.every((s) => s.payments === 2)).toBe(true)
    expect(comparison(plan)).toEqual({ direct: 4, planned: 4, fewer: false })
  })
})

describe('properties', () => {
  const ids = [A, B, C, D]
  const member = fc.constantFrom(...ids)
  const item = fc.oneof(
    fc
      .tuple(
        fc.nat(10_000),
        member,
        fc.uniqueArray(member, { minLength: 1 }),
        fc.bigInt({ min: 1n, max: 100_000n }),
      )
      .map(([n, payer, who, each]) =>
        expense(n, payer, Object.fromEntries(who.map((w) => [w, each]))),
      ),
    fc
      .tuple(
        fc.nat(10_000),
        member,
        member,
        fc.bigInt({ min: 1n, max: 100_000n }),
      )
      .filter(([, f, t]) => f !== t)
      .map(([n, f, t, x]) => payment(n, f, t, x)),
  )

  it('every suggestion fits the live cap (so it only moves balances toward 0), and together they square the group', () => {
    fc.assert(
      fc.property(fc.array(item, { maxLength: 12 }), (activity) => {
        const members = netsOf(ids, activity)
        const plan = settlePlan(members, ledgerOf(activity), USD_THRESHOLD)!
        const ctx = {
          members: members.map((m) => ({ ...m, name: m.id, removed: false })),
        } as unknown as SettleContext
        const net = new Map(members.map((m) => [m.id, m.net]))
        for (const s of [...plan.suggestions, ...plan.small]) {
          expect(s.amount).toBeGreaterThan(0n)
          expect(s.amount).toBeLessThanOrEqual(settleCap(ctx, s.from, s.to))
          net.set(s.from, net.get(s.from)! + s.amount)
          net.set(s.to, net.get(s.to)! - s.amount)
        }
        for (const v of net.values()) expect(v).toBe(0n)
        expect(plan.small.every((s) => s.amount < 100n)).toBe(true)
        expect(plan.suggestions.every((s) => s.amount >= 100n)).toBe(true)
      }),
    )
  })

  it("the server's per-pair sums plan exactly as the raw ledger does (#166)", () => {
    fc.assert(
      fc.property(fc.array(item, { maxLength: 12 }), (activity) => {
        const members = netsOf(ids, activity)
        expect(
          settlePlan(members, ledgerSummary(activity), USD_THRESHOLD),
        ).toEqual(settlePlan(members, ledgerOf(activity), USD_THRESHOLD))
      }),
    )
  })
})
