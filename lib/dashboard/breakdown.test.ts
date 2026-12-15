// @vitest-environment node
import fc from 'fast-check'
import { percentLabel, spendingBreakdown } from './breakdown'
import type { ExpenseItem } from './rows'

function expense(
  name: string,
  groupAmount: bigint,
  icon = 'tag',
): Pick<ExpenseItem, 'category' | 'groupAmount'> {
  return { category: { name, icon }, groupAmount }
}

describe('spendingBreakdown', () => {
  it('totals each category, largest first, with exact percentages', () => {
    const got = spendingBreakdown([
      expense('Food & Drink', 3000n, 'utensils'),
      expense('Transport', 1000n, 'car'),
      expense('Food & Drink', 2000n, 'utensils'),
      expense('Gear', 4000n),
    ])
    expect(got.total).toBe(10000n)
    expect(got.rows).toEqual([
      {
        name: 'Food & Drink',
        icon: 'utensils',
        count: 2,
        total: 5000n,
        tenths: 500,
      },
      { name: 'Gear', icon: 'tag', count: 1, total: 4000n, tenths: 400 },
      { name: 'Transport', icon: 'car', count: 1, total: 1000n, tenths: 100 },
    ])
  })

  it('splits rounding by largest remainder, so the percentages add up to 100%', () => {
    const got = spendingBreakdown([
      expense('A', 1n),
      expense('B', 1n),
      expense('C', 1n),
    ])
    // 33.3 + 33.3 + 33.3 = 99.9: the extra tenth goes to the first by name.
    expect(got.rows.map((r) => r.tenths)).toEqual([334, 333, 333])
  })

  it('breaks ties in total by name', () => {
    const got = spendingBreakdown([expense('Zoo', 5n), expense('Art', 5n)])
    expect(got.rows.map((r) => r.name)).toEqual(['Art', 'Zoo'])
  })

  it('is empty with no expenses', () => {
    expect(spendingBreakdown([])).toEqual({ total: 0n, rows: [] })
  })

  it('gives a zero-total category 0% (refunds can net to zero)', () => {
    const got = spendingBreakdown([expense('A', 0n), expense('B', 10n)])
    expect(got.rows.map((r) => [r.name, r.tenths])).toEqual([
      ['B', 1000],
      ['A', 0],
    ])
  })

  it('always sums to exactly 100.0% for positive totals (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F', 'G'),
            amount: fc.bigInt({ min: 0n, max: 10n ** 15n }),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        (items) => {
          const got = spendingBreakdown(
            items.map((i) => expense(i.name, i.amount)),
          )
          fc.pre(got.total > 0n)
          expect(got.rows.reduce((s, r) => s + r.tenths, 0)).toBe(1000)
          expect(got.rows.reduce((s, r) => s + r.total, 0n)).toBe(got.total)
          for (const r of got.rows) {
            // Within one tenth of the exact share.
            const exact = Number((r.total * 100_000n) / got.total) / 100
            expect(Math.abs(r.tenths - exact)).toBeLessThan(1)
          }
        },
      ),
    )
  })
})

describe('percentLabel', () => {
  it.each([
    [1000, '100%'],
    [500, '50%'],
    [333, '33.3%'],
    [0, '0%'],
    [4, '0.4%'],
  ])('%i tenths reads %s', (tenths, label) => {
    expect(percentLabel(tenths)).toBe(label)
  })
})
