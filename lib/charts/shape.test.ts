// @vitest-environment node
// Pure data shaping for the charts (#15): expenses only, filters applied,
// money summed as bigint.
import fc from 'fast-check'
import {
  MAX_BUCKETS,
  categoryBreakdown,
  chartExpenses,
  memberContributions,
  spendingOverTime,
} from './shape'
import type {
  ChartActivity,
  ChartExpense,
  ChartMember,
  ChartSettlement,
} from './types'

const members: ChartMember[] = [
  { id: 'a', name: 'Alex', removed: false },
  { id: 'b', name: 'Blair', removed: false },
  { id: 'c', name: 'Casey', removed: true },
]

let next = 0
function expense(
  occurredOn: string,
  amount: bigint,
  category = 'Food',
  payerId = 'a',
  splits: ChartExpense['splits'] = [
    { memberId: 'a', owed: amount / 2n },
    { memberId: 'b', owed: amount - amount / 2n },
  ],
): ChartExpense {
  return {
    kind: 'expense',
    id: `e${next++}`,
    payerId,
    occurredOn,
    groupAmount: amount,
    category: { name: category, icon: 'tag' },
    splits,
  }
}

const settlement = (occurredOn: string, amount: bigint): ChartSettlement => ({
  kind: 'settlement',
  id: `s${next++}`,
  occurredOn,
  groupAmount: amount,
})

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

describe('chartExpenses', () => {
  const items: ChartActivity[] = [
    expense('2024-01-05', 1000n, 'Food', 'a'),
    settlement('2024-01-06', 500n),
    expense('2024-01-10', 2000n, 'Transport', 'b', [
      { memberId: 'b', owed: 2000n },
    ]),
    expense('2024-02-01', 3000n, 'Food', 'b', [{ memberId: 'b', owed: 3000n }]),
  ]

  it('drops settlements', () => {
    expect(chartExpenses(items).map((e) => e.kind)).toEqual([
      'expense',
      'expense',
      'expense',
    ])
  })

  it('applies an inclusive date range', () => {
    const got = chartExpenses(items, { from: '2024-01-10', to: '2024-02-01' })
    expect(got.map((e) => e.occurredOn)).toEqual(['2024-01-10', '2024-02-01'])
  })

  it('filters by category', () => {
    const got = chartExpenses(items, { categories: ['Transport'] })
    expect(got.map((e) => e.category.name)).toEqual(['Transport'])
  })

  it('matches a member as payer or participant', () => {
    // 'a' paid the first and owes part of it; never in the other two.
    expect(chartExpenses(items, { memberIds: ['a'] })).toHaveLength(1)
    expect(chartExpenses(items, { memberIds: ['b'] })).toHaveLength(3)
  })

  it('narrows a member to payer or participant with memberRole', () => {
    // 'b' paid the last two and shares all three.
    expect(
      chartExpenses(items, { memberIds: ['b'], memberRole: 'payer' }),
    ).toHaveLength(2)
    expect(
      chartExpenses(items, { memberIds: ['b'], memberRole: 'participant' }),
    ).toHaveLength(3)
    expect(
      chartExpenses(items, { memberIds: ['a'], memberRole: 'payer' }),
    ).toHaveLength(1)
    expect(
      chartExpenses(items, { memberIds: ['b'], memberRole: 'any' }),
    ).toHaveLength(3)
  })

  it('combines filters', () => {
    const got = chartExpenses(items, {
      from: '2024-01-01',
      to: '2024-01-31',
      categories: ['Food'],
      memberIds: ['b'],
    })
    expect(got.map((e) => e.occurredOn)).toEqual(['2024-01-05'])
  })

  it('treats empty filter lists as "no filter"', () => {
    expect(
      chartExpenses(items, { categories: [], memberIds: [] }),
    ).toHaveLength(3)
  })
})

describe('spendingOverTime', () => {
  it('has no buckets when no expense matches, even with both dates set', () => {
    // Zero-filled buckets would draw (and export) a flat line while the
    // other charts say nothing matches.
    expect(
      spendingOverTime([], { from: '2024-03-01', to: '2024-03-31' }),
    ).toEqual({ granularity: 'day', buckets: [] })
  })

  it('uses days for up to a month, with empty days as zero', () => {
    const got = spendingOverTime([
      expense('2024-03-01', 100n),
      expense('2024-03-03', 250n),
      expense('2024-03-03', 50n),
    ])
    expect(got.granularity).toBe('day')
    expect(got.buckets.map((b) => [b.start, b.total, b.count])).toEqual([
      ['2024-03-01', 100n, 1],
      ['2024-03-02', 0n, 0],
      ['2024-03-03', 300n, 2],
    ])
  })

  it('uses Monday weeks up to 26 weeks', () => {
    const got = spendingOverTime([
      expense('2024-03-01', 100n), // a Friday: its week starts Feb 26
      expense('2024-04-15', 200n), // a Monday
    ])
    expect(got.granularity).toBe('week')
    expect(got.buckets[0]).toMatchObject({
      start: '2024-02-26',
      end: '2024-03-03',
    })
    expect(got.buckets.at(-1)).toMatchObject({
      start: '2024-04-15',
      total: 200n,
    })
  })

  it('uses calendar months beyond that', () => {
    const got = spendingOverTime([
      expense('2024-01-31', 100n),
      expense('2024-12-01', 200n),
    ])
    expect(got.granularity).toBe('month')
    expect(got.buckets).toHaveLength(12)
    expect(got.buckets[1]).toMatchObject({
      start: '2024-02-01',
      end: '2024-02-29',
      total: 0n,
    })
  })

  it('keeps expenses in years 0001 and 0099 (no 1900s mapping)', () => {
    for (const year of ['0001', '0099']) {
      const got = spendingOverTime([
        expense(`${year}-01-15`, 100n),
        expense(`${year}-12-15`, 200n),
      ])
      expect(got.granularity).toBe('month')
      expect(got.buckets).toHaveLength(12)
      expect(got.buckets[0].start).toBe(`${year}-01-01`)
      expect(got.buckets[1]).toMatchObject({
        start: `${year}-02-01`,
        end: `${year}-02-28`,
      })
      expect(got.buckets.at(-1)).toMatchObject({
        start: `${year}-12-01`,
        end: `${year}-12-31`,
        total: 200n,
      })
      expect(sum(got.buckets.map((b) => b.total))).toBe(300n)
    }
  })

  it('grows the period until it fits, up to the widest span allowed', () => {
    // save_expense accepts 0001-01-01 up to tomorrow.
    const cases: [string, string, string, number][] = [
      ['2024-01-01', '2026-12-31', 'month', 36],
      ['2020-01-01', '2026-12-31', 'quarter', 28],
      ['1990-01-01', '2026-12-31', 'year', 37],
      ['1700-01-01', '2026-12-31', 'decade', 33],
      ['0001-01-01', '2027-12-31', 'century', 21],
    ]
    for (const [from, to, granularity, count] of cases) {
      const got = spendingOverTime([expense(from, 100n), expense(to, 200n)])
      expect(got.granularity).toBe(granularity)
      expect(got.buckets).toHaveLength(count)
      expect(sum(got.buckets.map((b) => b.total))).toBe(300n)
    }
  })

  it('never returns more than MAX_BUCKETS periods past the week view', () => {
    const day = fc
      .integer({ min: 0, max: 740_000 })
      .map((n) =>
        new Date(Date.UTC(1970, 0, 1) + (n - 719_162) * 86_400_000)
          .toISOString()
          .slice(0, 10),
      )
    fc.assert(
      fc.property(day, day, (a, b) => {
        fc.pre(a >= '0001-01-01' && b >= '0001-01-01')
        const got = spendingOverTime([expense(a, 1n), expense(b, 2n)])
        if (got.granularity !== 'day' && got.granularity !== 'week') {
          expect(got.buckets.length).toBeLessThanOrEqual(MAX_BUCKETS)
        }
        expect(got.buckets[0].start >= '0001-01-01').toBe(true)
        expect(sum(got.buckets.map((x) => x.total))).toBe(3n)
      }),
    )
  })

  it('spans the filter range when one is given', () => {
    const got = spendingOverTime([expense('2024-03-02', 100n)], {
      from: '2024-03-01',
      to: '2024-03-04',
    })
    expect(got.buckets.map((b) => b.start)).toEqual([
      '2024-03-01',
      '2024-03-02',
      '2024-03-03',
      '2024-03-04',
    ])
  })

  it('drops expenses outside a mid-period range, and clips the edge buckets', () => {
    // 2024-03-06 is a Wednesday: its week starts Monday the 4th.
    const got = spendingOverTime(
      [
        expense('2024-03-04', 100n), // same week, before the range
        expense('2024-03-06', 200n),
        expense('2024-04-20', 400n),
        expense('2024-04-22', 800n), // same week as the 20th, after the range
      ],
      { from: '2024-03-06', to: '2024-04-20' },
    )
    expect(got.granularity).toBe('week')
    expect(got.buckets[0]).toMatchObject({
      start: '2024-03-06',
      end: '2024-03-10',
      total: 200n,
      count: 1,
    })
    expect(got.buckets.at(-1)).toMatchObject({
      start: '2024-04-15',
      end: '2024-04-20',
      total: 400n,
    })
    expect(sum(got.buckets.map((b) => b.total))).toBe(600n)
  })

  it('is empty with no expenses and no range', () => {
    expect(spendingOverTime([]).buckets).toEqual([])
  })

  it('a single expense gives a single bucket', () => {
    const got = spendingOverTime([expense('2024-03-02', 100n)])
    expect(got.buckets).toHaveLength(1)
  })

  const day = fc
    .integer({ min: 0, max: 3 * 366 })
    .map((n) =>
      new Date(Date.UTC(2023, 0, 1) + n * 86_400_000)
        .toISOString()
        .slice(0, 10),
    )
  const anExpense = fc
    .tuple(day, fc.bigInt({ min: 0n, max: 10n ** 15n }))
    .map(([d, amount]) => expense(d, amount))

  it('keeps every minor unit and leaves no gaps', () => {
    fc.assert(
      fc.property(fc.array(anExpense, { maxLength: 40 }), (expenses) => {
        const { buckets } = spendingOverTime(expenses)
        expect(sum(buckets.map((b) => b.total))).toBe(
          sum(expenses.map((e) => e.groupAmount)),
        )
        expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(expenses.length)
        for (let i = 1; i < buckets.length; i++) {
          const after = new Date(`${buckets[i - 1].end}T00:00:00Z`)
          after.setUTCDate(after.getUTCDate() + 1)
          expect(buckets[i].start).toBe(after.toISOString().slice(0, 10))
        }
      }),
    )
  })
})

describe('categoryBreakdown', () => {
  it('sorts by total, then name, with fractions of the whole', () => {
    const got = categoryBreakdown([
      expense('2024-01-01', 300n, 'Transport'),
      expense('2024-01-01', 100n, 'Food'),
      expense('2024-01-02', 200n, 'Food'),
      expense('2024-01-03', 100n, 'Gifts'),
    ])
    expect(got.total).toBe(700n)
    expect(got.slices.map((s) => [s.name, s.total, s.count])).toEqual([
      ['Food', 300n, 2],
      ['Transport', 300n, 1],
      ['Gifts', 100n, 1],
    ])
    expect(got.slices[2].fraction).toBeCloseTo(1 / 7, 6)
  })

  it('folds the tail into "Other" past the limit', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
    const got = categoryBreakdown(
      names.map((n, i) => expense('2024-01-01', BigInt(100 - i), n)),
    )
    expect(got.slices).toHaveLength(8)
    expect(got.categories).toBe(9)
    expect(got.slices.at(-1)).toMatchObject({
      key: 'aggregate:other',
      name: 'Other (2 categories)',
      isOther: true,
      total: 93n + 92n,
      count: 2,
    })
  })

  it('keeps a real "Other" category apart from the folded tail', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'Other', 'H', 'I']
    const got = categoryBreakdown(
      names.map((n, i) => expense('2024-01-01', BigInt(100 - i), n)),
    )
    const keys = got.slices.map((s) => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(got.slices[6]).toMatchObject({
      key: 'category:Other',
      isOther: false,
    })
    expect(got.slices[7]).toMatchObject({
      key: 'aggregate:other',
      name: 'Other (2 categories)',
    })
    expect(got.slices[6].name).not.toBe(got.slices[7].name)
  })

  it('does not fold a single extra category', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
    const got = categoryBreakdown(
      names.map((n) => expense('2024-01-01', 10n, n)),
    )
    expect(got.slices.map((s) => s.name)).toEqual(names)
  })

  it('never rounds a tiny share to zero', () => {
    const got = categoryBreakdown([
      expense('2024-01-01', 10n ** 15n, 'Rent'),
      expense('2024-01-01', 1n, 'Gum'),
    ])
    expect(got.slices[1].fraction).toBeGreaterThan(0)
    expect(got.slices[1].fraction).toBeCloseTo(1e-15, 25)
  })

  it('leaves zero totals at fraction 0 rather than NaN', () => {
    const got = categoryBreakdown([expense('2024-01-01', 0n)])
    expect(got.slices[0].fraction).toBe(0)
  })

  it('keeps the total and fractions consistent', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'),
            fc.bigInt({ min: 1n, max: 10n ** 15n }),
          ),
          { minLength: 1, maxLength: 30 },
        ),
        (rows) => {
          const got = categoryBreakdown(
            rows.map(([n, a]) => expense('2024-01-01', a, n)),
          )
          expect(sum(got.slices.map((s) => s.total))).toBe(got.total)
          const fractions = got.slices.reduce((a, s) => a + s.fraction, 0)
          expect(fractions).toBeCloseTo(1, 4)
        },
      ),
    )
  })
})

describe('memberContributions', () => {
  it('separates what each member paid from their share', () => {
    const got = memberContributions(
      [
        expense('2024-01-01', 1000n, 'Food', 'a'),
        expense('2024-01-02', 600n, 'Food', 'b', [
          { memberId: 'a', owed: 200n },
          { memberId: 'b', owed: 400n },
        ]),
      ],
      members,
    )
    expect(got.map((m) => [m.memberId, m.paid, m.share])).toEqual([
      ['a', 1000n, 700n],
      ['b', 600n, 900n],
    ])
  })

  it('keeps a removed member only while they have amounts', () => {
    const got = memberContributions(
      [
        expense('2024-01-01', 100n, 'Food', 'c', [
          { memberId: 'c', owed: 100n },
        ]),
      ],
      members,
    )
    expect(got.map((m) => m.memberId)).toEqual(['a', 'b', 'c'])
  })

  it('pays out and shares exactly the expenses total', () => {
    const anExpense = fc
      .tuple(
        fc.constantFrom('a', 'b', 'c'),
        fc.array(fc.bigInt({ min: 0n, max: 10n ** 12n }), {
          minLength: 1,
          maxLength: 3,
        }),
      )
      .map(([payer, owed]) =>
        expense(
          '2024-01-01',
          sum(owed),
          'Food',
          payer,
          owed.map((o, i) => ({ memberId: ['a', 'b', 'c'][i], owed: o })),
        ),
      )
    fc.assert(
      fc.property(fc.array(anExpense, { maxLength: 20 }), (expenses) => {
        const got = memberContributions(expenses, members)
        const total = sum(expenses.map((e) => e.groupAmount))
        expect(sum(got.map((m) => m.paid))).toBe(total)
        expect(sum(got.map((m) => m.share))).toBe(total)
      }),
    )
  })
})

describe('memberContributions and deleted accounts (#28)', () => {
  it('carries the flag, false when the member has none', () => {
    const rows = memberContributions(
      [],
      [
        { id: 'a', name: 'Alex', removed: false, accountDeleted: true },
        { id: 'b', name: 'Blair', removed: false },
      ],
    )
    expect(rows.map((r) => [r.name, r.accountDeleted])).toEqual([
      ['Alex', true],
      ['Blair', false],
    ])
  })
})
