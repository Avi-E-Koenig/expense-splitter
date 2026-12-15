// Guards the hand-converted fixtures against the FM JSON they came from.
// Not an allocate test: it only checks the inputs Avi's tests rely on.
import sample from '@/data/sample-groups.json'
import { fmFixtures } from './fixtures'

const DECIMALS = { USD: 2, JPY: 0 } as const

// JSON numbers → minor units via their decimal text, never via float maths.
function toMinor(value: number, decimals: number): bigint {
  const [whole, fraction = ''] = String(value).split('.')
  return BigInt(whole + fraction.padEnd(decimals, '0'))
}

describe('FM fixtures match data/sample-groups.json', () => {
  for (const fixture of fmFixtures) {
    it(fixture.expenseId, () => {
      const group = sample.groups.find((g) =>
        g.expenses.some((e) => e.id === fixture.expenseId),
      )!
      const expense = group.expenses.find((e) => e.id === fixture.expenseId)!
      const decimals = DECIMALS[fixture.currency]

      expect(expense.currency).toBe(fixture.currency)
      expect(toMinor(expense.amount, decimals)).toBe(fixture.totalMinor)
      expect(expense.paidBy).toBe(fixture.payerId)

      const memberIds = group.members.map((m) => m.id)
      for (const m of fixture.members) {
        expect(memberIds.indexOf(m.id)).toBe(m.order)
      }

      const splits = Object.fromEntries(
        expense.splits.map((s) => [s.memberId, toMinor(s.amount, decimals)]),
      )
      expect(splits).toEqual(fixture.fmSplits)
    })
  }
})
