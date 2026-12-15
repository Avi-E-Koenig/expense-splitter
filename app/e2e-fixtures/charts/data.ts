import type {
  ChartActivity,
  ChartExpense,
  ChartMember,
} from '@/lib/charts/types'

/** A two-week trip in USD, four members, one removed after paying. */
export const members: ChartMember[] = [
  { id: 'alex', name: 'Alex Chen', removed: false },
  { id: 'jordan', name: 'Jordan Park', removed: false },
  { id: 'sam', name: 'Sam Rivera', removed: false },
  { id: 'taylor', name: 'Taylor Kim', removed: true },
]

const everyone = ['alex', 'jordan', 'sam', 'taylor']

/** An equal split, remainder to the first members (like allocate()). */
function expense(
  id: string,
  occurredOn: string,
  cents: bigint,
  category: string,
  payerId: string,
  among: readonly string[] = everyone,
): ChartExpense {
  const n = BigInt(among.length)
  const base = cents / n
  const extra = cents % n
  return {
    kind: 'expense',
    id,
    payerId,
    occurredOn,
    groupAmount: cents,
    category: { name: category, icon: 'tag' },
    splits: among.map((memberId, i) => ({
      memberId,
      owed: base + (BigInt(i) < extra ? 1n : 0n),
    })),
  }
}

export const activity: ChartActivity[] = [
  expense('e1', '2024-03-15', 23650n, 'Transport', 'alex'),
  expense('e2', '2024-03-16', 56280n, 'Accommodation', 'alex'),
  expense('e3', '2024-03-16', 21708n, 'Food & Drink', 'jordan'),
  expense('e4', '2024-03-17', 8576n, 'Entertainment', 'sam'),
  expense('e5', '2024-03-18', 4120n, 'Food & Drink', 'taylor'),
  expense('e6', '2024-03-19', 12900n, 'Shopping', 'jordan', ['jordan', 'sam']),
  expense('e7', '2024-03-20', 3015n, 'Transport', 'sam'),
  expense('e8', '2024-03-21', 9850n, 'Food & Drink', 'alex'),
  expense('e9', '2024-03-22', 2400n, 'Groceries', 'taylor'),
  expense('e10', '2024-03-22', 6000n, 'Entertainment', 'jordan'),
  expense('e11', '2024-03-24', 1800n, 'Gifts', 'sam', ['sam']),
  expense('e12', '2024-03-25', 1500n, 'Health', 'alex'),
  expense('e13', '2024-03-26', 950n, 'Utilities', 'jordan'),
  expense('e14', '2024-03-27', 7425n, 'Food & Drink', 'sam'),
  // A settlement: moves money, so no chart may count it.
  {
    kind: 'settlement',
    id: 's1',
    occurredOn: '2024-03-28',
    groupAmount: 50000n,
  },
]

/** The extreme case: the largest amount, long names (reflow at 320px). */
export const extremeMembers: ChartMember[] = [
  {
    id: 'long',
    name: 'Maximiliana Wolfeschlegelsteinhausenbergerdorff',
    removed: false,
  },
  { id: 'short', name: 'Bo', removed: false },
]

export const extremeActivity: ChartActivity[] = [
  expense('x1', '2024-03-15', 999_999_999_999_999n, 'Other', 'long', [
    'long',
    'short',
  ]),
  expense(
    'x2',
    '2024-03-16',
    1n,
    'Supercalifragilisticexpialidocious souvenirs and assorted trinkets',
    'short',
    ['short'],
  ),
]
