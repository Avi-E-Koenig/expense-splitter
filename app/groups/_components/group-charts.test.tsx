import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  ActivityItem,
  ExpenseItem,
  Group,
  Member,
} from '@/lib/dashboard/rows'
import { GroupCharts } from './group-charts'

const download = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/components/charts/export-png', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  downloadPng: download,
}))

const group: Group = {
  id: 'g1',
  name: 'Trip <b>to</b> Japan',
  description: null,
  currency: 'USD',
  createdAt: '2024-03-15T09:00:00Z',
}

const member = (id: string, name: string): Member => ({
  id,
  name,
  color: '#6366F1',
  sortOrder: 0,
  removed: false,
  isYou: id === 'alex',
})
const members = [member('alex', 'Alex Chen'), member('jordan', 'Jordan Park')]

function expense(
  id: string,
  occurredOn: string,
  amount: bigint,
  category: string,
): ExpenseItem {
  return {
    kind: 'expense',
    id,
    description: id,
    payerId: 'alex',
    occurredOn,
    createdAt: `${occurredOn}T12:00:00Z`,
    amount,
    currency: 'USD',
    groupAmount: amount,
    fxRate: '1',
    splitType: 'equal',
    recurring: null,
    notes: null,
    category: { name: category, icon: 'utensils' },
    splits: [
      {
        expenseId: id,
        memberId: 'alex',
        share: amount / 2n,
        owed: amount / 2n,
      },
      {
        expenseId: id,
        memberId: 'jordan',
        share: amount - amount / 2n,
        owed: amount - amount / 2n,
      },
    ],
  }
}

const activity: ActivityItem[] = [
  expense('e1', '2024-03-15', 10000n, 'Food & Drink'),
  expense('e2', '2024-03-20', 2550n, 'Transport'),
  {
    kind: 'settlement',
    id: 's1',
    from: 'jordan',
    to: 'alex',
    occurredOn: '2024-03-21',
    createdAt: '2024-03-21T12:00:00Z',
    amount: 5000n,
    currency: 'USD',
    groupAmount: 5000n,
    note: null,
  },
]

describe('GroupCharts', () => {
  it('charts the expenses, never the settlement', () => {
    render(<GroupCharts group={group} members={members} activity={activity} />)
    const section = screen.getByRole('region', { name: 'Spending' })
    expect(within(section).getAllByRole('figure')).toHaveLength(3)
    expect(
      screen.getByRole('figure', { name: 'Spending over time' }),
    ).toHaveTextContent('$125.50 across 2 expenses')
    expect(
      screen.getByRole('figure', { name: 'Paid vs share' }),
    ).toHaveTextContent('paid $125.50 against a $62.75 share')
  })

  it('says there are no expenses yet in a new group', () => {
    render(<GroupCharts group={group} members={members} activity={[]} />)
    expect(screen.getAllByText('No expenses yet.')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /Export PNG/ })).toBeNull()
  })

  it('exports a PNG labelled with group, currency and range', async () => {
    const user = userEvent.setup()
    render(<GroupCharts group={group} members={members} activity={activity} />)
    await user.click(
      screen.getByRole('button', { name: 'Export PNG: Spending by category' }),
    )
    expect(download).toHaveBeenCalledTimes(1)
    const [svg, , , fileName] = download.mock.calls[0] as unknown as [
      SVGSVGElement,
      number,
      number,
      string,
    ]
    expect(fileName).toBe(
      'trip-b-to-b-japan_spending-by-category_2024-03-15_2024-03-20.png',
    )
    const lines = [...svg.querySelectorAll(':scope > text')].map(
      (t) => t.textContent,
    )
    expect(lines.slice(0, 3)).toEqual([
      'Trip <b>to</b> Japan',
      'Spending by category',
      'USD · All expenses · Mar 15 – 20, 2024',
    ])
    // The group's name stays text: no element was parsed out of it.
    expect(svg.querySelector('b')).toBeNull()
    // The legend names every slice with its amount.
    expect(lines).toContain('Food & Drink: $100.00 (79.7%)')
  })
})
