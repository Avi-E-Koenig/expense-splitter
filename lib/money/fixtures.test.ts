// Guards the hand-converted fixtures against the FM JSON they came from.
// Not an allocate test: it only checks the inputs Avi's tests rely on.
import sample from '@/data/sample-groups.json'
import { FM_MEMBER_IDS, fmFixtures } from './fixtures'

const DECIMALS = { USD: 2, JPY: 0 } as const
const SPLIT_TYPES = {
  equal: 'equal',
  shares: 'shares',
  percent: 'percentage',
  exact: 'exact',
} as const

// JSON numbers → minor units via their decimal text, never via float maths.
function toMinor(value: number, decimals: number): bigint {
  const [whole, fraction = ''] = String(value).split('.')
  return BigInt(whole + fraction.padEnd(decimals, '0'))
}

const uuidOf = (fmId: string) =>
  FM_MEMBER_IDS[fmId as keyof typeof FM_MEMBER_IDS]

describe('FM fixtures match data/sample-groups.json', () => {
  it('maps every FM member to a distinct canonical lowercase UUID', () => {
    const uuids = Object.values(FM_MEMBER_IDS)
    expect(new Set(uuids).size).toBe(uuids.length)
    for (const id of uuids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      )
    }
  })

  for (const fixture of fmFixtures) {
    it(fixture.expenseId, () => {
      const group = sample.groups.find((g) =>
        g.expenses.some((e) => e.id === fixture.expenseId),
      )!
      const expense = group.expenses.find((e) => e.id === fixture.expenseId)!
      const decimals = DECIMALS[fixture.currency]

      expect(expense.currency).toBe(fixture.currency)
      expect(expense.splitType).toBe(SPLIT_TYPES[fixture.splitType])
      expect(toMinor(expense.amount, decimals)).toBe(fixture.totalMinor)
      expect(uuidOf(expense.paidBy)).toBe(fixture.payerId)

      // Same participants, in group member order, with the same inputs.
      const expected = expense.splits.map((s) => {
        const split: { order: number } & Record<string, unknown> = {
          id: uuidOf(s.memberId),
          order: group.members.findIndex((m) => m.id === s.memberId),
        }
        if ('shares' in s) split.shares = BigInt(s.shares as number)
        if ('percentage' in s) split.percent = String(s.percentage)
        if (fixture.splitType === 'exact') {
          split.amountMinor = toMinor(s.amount, decimals)
        }
        return split
      })
      const byOrder = (a: { order: number }, b: { order: number }) =>
        a.order - b.order
      expect([...fixture.members].sort(byOrder)).toEqual(expected.sort(byOrder))

      const splits = Object.fromEntries(
        expense.splits.map((s) => [
          uuidOf(s.memberId),
          toMinor(s.amount, decimals),
        ]),
      )
      expect(splits).toEqual(fixture.fmSplits)
    })
  }
})
