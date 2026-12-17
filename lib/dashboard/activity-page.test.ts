// @vitest-environment node
import fc from 'fast-check'
import {
  ACTIVITY_PAGE_SIZE,
  activityPage,
  activityTotals,
  cursorOf,
  ledgerSummary,
  parseCursor,
} from './activity-page'
import { newestFirst, type ActivityItem, type ExpenseItem } from './rows'

const U = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function expense(
  n: number,
  occurredOn: string,
  createdAt: string,
): ExpenseItem {
  return {
    kind: 'expense',
    id: U(n),
    description: `e${n}`,
    payerId: U(900),
    occurredOn,
    createdAt,
    amount: 100n,
    currency: 'USD',
    groupAmount: 100n,
    fxRate: '1',
    splitType: 'equal',
    recurring: null,
    notes: null,
    category: { name: 'Other', icon: 'ellipsis' },
    splits: [{ expenseId: U(n), memberId: U(901), share: 100n, owed: 100n }],
    version: 1,
  }
}

/** n rows over a few days, with same-day and same-instant ties. */
function ledger(n: number): ActivityItem[] {
  const items: ActivityItem[] = []
  for (let i = 0; i < n; i++) {
    const day = `2024-03-${String(1 + (i % 7)).padStart(2, '0')}`
    const at = `2024-03-20T10:00:0${i % 3}.12345${i % 2}+00:00`
    items.push(expense(i, day, at))
  }
  return items.sort(newestFirst)
}

describe('activityPage', () => {
  it('starts with the first ACTIVITY_PAGE_SIZE rows', () => {
    const all = ledger(60)
    const page = activityPage(all, {})
    expect(page.items).toEqual(all.slice(0, ACTIVITY_PAGE_SIZE))
    expect(page.hasMore).toBe(true)
    expect(activityPage(all.slice(0, 10), {})).toEqual({
      items: all.slice(0, 10),
      hasMore: false,
    })
  })

  it('walks every row exactly once, in order, page after page (property)', () => {
    fc.assert(
      fc.property(fc.nat(130), (n) => {
        const all = ledger(n)
        const seen: ActivityItem[] = []
        let page = activityPage(all, {})
        seen.push(...page.items)
        while (page.hasMore) {
          page = activityPage(all, { after: cursorOf(seen.at(-1)!) })
          expect(page.items.length).toBeGreaterThan(0)
          seen.push(...page.items)
        }
        expect(seen).toEqual(all)
      }),
    )
  })

  it('is keyset, not offset: a row added or removed above the cursor moves nothing below it', () => {
    const all = ledger(60)
    const first = activityPage(all, {})
    const cursor = cursorOf(first.items.at(-1)!)
    const newer = expense(500, '2024-03-31', '2024-03-31T00:00:00+00:00')
    const changed = [newer, ...all.filter((i) => i !== all[3])].sort(
      newestFirst,
    )
    expect(activityPage(changed, { after: cursor }).items).toEqual(
      all.slice(ACTIVITY_PAGE_SIZE, 2 * ACTIVITY_PAGE_SIZE),
    )
  })

  it('carries on after a cursor whose row is gone', () => {
    const all = ledger(60)
    const gone = all[30]!
    const page = activityPage(
      all.filter((i) => i !== gone),
      { after: cursorOf(gone) },
    )
    expect(page.items[0]).toBe(all[31])
  })

  it('through: every row up to and including the cursor, from the top', () => {
    const all = ledger(60)
    const page = activityPage(all, { through: cursorOf(all[41]!) })
    expect(page.items).toEqual(all.slice(0, 42))
    expect(page.hasMore).toBe(true)
    const last = activityPage(all, { through: cursorOf(all[59]!) })
    expect(last).toEqual({ items: all, hasMore: false })
    // A cursor whose row was deleted still marks the same place.
    const without = all.filter((i) => i !== all[41])
    expect(
      activityPage(without, { through: cursorOf(all[41]!) }).items,
    ).toEqual(without.slice(0, 41))
  })
})

describe('parseCursor', () => {
  const good = {
    occurredOn: '2024-03-10',
    createdAt: '2024-03-10T10:00:00.123456+00:00',
    id: U(1),
  }

  it('takes a well-formed cursor', () => {
    expect(parseCursor(good)).toEqual(good)
  })

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['an extra key', { ...good, extra: 1 }],
    ['a missing key', { occurredOn: good.occurredOn, id: good.id }],
    ['an impossible day', { ...good, occurredOn: '2024-02-30' }],
    ['a non-uuid id', { ...good, id: 'abc' }],
    ['an upper-case id', { ...good, id: U(1).replace('4000', '4ABC') }],
    ['a bad timestamp', { ...good, createdAt: 'yesterday' }],
    ['a huge timestamp', { ...good, createdAt: 'x'.repeat(100) }],
    ['a numeric day', { ...good, occurredOn: 20240310 }],
  ])('refuses %s', (_, value) => {
    expect(parseCursor(value)).toBeNull()
  })
})

describe('activityTotals and ledgerSummary', () => {
  it('count expenses and settlements apart', () => {
    const settlement: ActivityItem = {
      kind: 'settlement',
      id: U(77),
      from: U(901),
      to: U(900),
      occurredOn: '2024-03-02',
      createdAt: '2024-03-02T00:00:00+00:00',
      amount: 40n,
      currency: 'USD',
      groupAmount: 40n,
      note: null,
    }
    const items = [...ledger(3), settlement]
    expect(activityTotals(items)).toEqual({ expenses: 3, settlements: 1 })
    const summary = ledgerSummary(items)
    expect(summary.count).toBe(4)
    expect(summary.settlementTimes).toEqual([settlement.createdAt])
    // Each pair once: three splits of 100 owed to the payer, and the
    // settlement owed back.
    expect(summary.debts).toEqual(
      [
        { from: U(900), to: U(901), amount: 40n },
        { from: U(901), to: U(900), amount: 300n },
      ].sort((a, b) => (a.from < b.from ? -1 : 1)),
    )
  })
})
