import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  Balance,
  ExpenseItem,
  Group,
  Member,
  SettlementItem,
} from '@/lib/dashboard/rows'
import { ActivityList } from './activity-list'
import { BalanceCard } from './balance-card'
import { GroupNav } from './group-nav'
import { MemberBalances } from './member-balances'

const group: Group = {
  id: 'g1',
  name: 'Trip to Japan',
  description: null,
  currency: 'USD',
  createdAt: '2024-03-15T09:00:00Z',
}

const member = (id: string, name: string, extra: Partial<Member> = {}) => ({
  id,
  name,
  color: '#6366F1',
  sortOrder: 0,
  removed: false,
  isYou: false,
  ...extra,
})

const members: Member[] = [
  member('alex', 'Alex Chen', { isYou: true }),
  member('jordan', 'Jordan Park'),
  member('taylor', 'Taylor Kim'),
]

const balance = (memberId: string, net: bigint): Balance => ({
  memberId,
  paid: 112304n,
  owed: 75658n,
  settledOut: 0n,
  settledIn: 0n,
  net,
})

describe('BalanceCard', () => {
  it.each([
    [21646n, 'You are owed', '+$216.46'],
    [-500n, 'You owe', '−$5.00'],
    [0n, 'You are settled up', '$0.00'],
  ])('net %s: words, sign and amount', (net, words, amount) => {
    render(<BalanceCard group={group} balance={balance('alex', net)} />)
    const card = screen.getByRole('region', { name: 'Your balance' })
    expect(card).toHaveTextContent(words)
    expect(card).toHaveTextContent(amount)
    expect(card).toHaveTextContent('You paid$1,123.04')
    expect(card).toHaveTextContent('Your share$756.58')
  })
})

describe('MemberBalances', () => {
  it('says who owes and who is owed', () => {
    render(
      <MemberBalances
        group={group}
        members={members}
        balances={[
          balance('alex', 100n),
          balance('jordan', -100n),
          balance('taylor', 0n),
        ]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Alex Chen (you)are owed+$1.00')
    expect(rows[1]).toHaveTextContent('Jordan Parkowes−$1.00')
    expect(rows[2]).toHaveTextContent('Taylor Kimsettled up')
  })

  it('lists a removed member only while they have a balance', () => {
    const { rerender } = render(
      <MemberBalances
        group={group}
        members={[member('gone', 'Gone Person', { removed: true })]}
        balances={[balance('gone', 0n)]}
      />,
    )
    expect(screen.queryByText(/Gone Person/)).toBeNull()
    rerender(
      <MemberBalances
        group={group}
        members={[member('gone', 'Gone Person', { removed: true })]}
        balances={[balance('gone', 250n)]}
      />,
    )
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'Gone Person (removed)is owed+$2.50',
    )
  })
})

const expense: ExpenseItem = {
  kind: 'expense',
  id: 'e1',
  description: 'Osaka Castle entry',
  payerId: 'jordan',
  occurredOn: '2024-03-26',
  createdAt: '2024-03-26T10:00:00Z',
  amount: 2400n,
  currency: 'JPY',
  groupAmount: 1608n,
  fxRate: '0.0067',
  splitType: 'equal',
  recurring: null,
  notes: 'Taylor skipped this one',
  category: { name: 'Entertainment', icon: 'ticket' },
  splits: [
    { expenseId: 'e1', memberId: 'alex', share: 800n, owed: 536n },
    { expenseId: 'e1', memberId: 'jordan', share: 1600n, owed: 1072n },
  ],
}

const settlement: SettlementItem = {
  kind: 'settlement',
  id: 's1',
  from: 'jordan',
  to: 'alex',
  occurredOn: '2024-03-24',
  createdAt: '2024-03-24T21:00:00Z',
  amount: 15000n,
  currency: 'USD',
  groupAmount: 15000n,
  note: null,
}

describe('ActivityList', () => {
  it('shows a foreign expense in both currencies, and its split on open', async () => {
    render(
      <ActivityList group={group} members={members} activity={[expense]} />,
    )
    // The first item is the row; the split's own items follow it.
    const row = screen.getAllByRole('listitem')[0]
    expect(row).toHaveTextContent('¥2,400')
    expect(row).toHaveTextContent('converted: ≈ $16.08')
    expect(row).toHaveTextContent('paid by Jordan Park')
    expect(row).toHaveTextContent('Mar 26, 2024')

    await userEvent.click(screen.getByText('Osaka Castle entry'))
    const shares = screen.getByRole('list', { name: 'Shares' })
    expect(within(shares).getAllByRole('listitem')[0]).toHaveTextContent(
      'Alex Chen (you)¥800 (converted: ≈ $5.36)',
    )
    expect(row).toHaveTextContent('Not in this split: Taylor Kim')
    expect(row).toHaveTextContent('1 JPY = 0.0067 USD')
    expect(row).toHaveTextContent('Taylor skipped this one')
  })

  it('marks settlements and shows no conversion for the group currency', () => {
    render(
      <ActivityList group={group} members={members} activity={[settlement]} />,
    )
    const row = screen.getByRole('listitem')
    expect(row).toHaveTextContent('Jordan Park paid Alex Chen (you)')
    expect(row).toHaveTextContent('Settlement')
    expect(row).toHaveTextContent('$150.00')
    expect(row).not.toHaveTextContent('≈')
  })

  it('counts, and has an empty state', () => {
    const { rerender } = render(
      <ActivityList
        group={group}
        members={members}
        activity={[expense, settlement]}
      />,
    )
    expect(screen.getByText('1 expense · 1 settlement')).toBeInTheDocument()
    rerender(<ActivityList group={group} members={members} activity={[]} />)
    expect(
      screen.getByText('No expenses or settlements yet.'),
    ).toBeInTheDocument()
  })
})

describe('GroupNav', () => {
  const groups = [
    { ...group, yourNet: 21646n },
    { ...group, id: 'g2', name: 'Apartment 4B', yourNet: -100n },
    { ...group, id: 'g3', name: 'Birthday', yourNet: 0n },
  ]

  it('marks the open group with aria-current and states each net in words', () => {
    render(<GroupNav groups={groups} currentId="g2" />)
    const nav = screen.getByRole('navigation', { name: 'Groups' })
    const links = within(nav).getAllByRole('link', { hidden: true })
    expect(links.map((l) => l.getAttribute('aria-current'))).toEqual([
      null,
      'page',
      null,
    ])
    expect(links[0]).toHaveTextContent('you are owed +$216.46')
    expect(links[1]).toHaveTextContent('you owe −$1.00')
    expect(links[2]).toHaveTextContent('settled up $0.00')
    expect(links[1]).toHaveAttribute('href', '/groups/g2')
  })

  it('opens and closes the mobile disclosure', async () => {
    render(<GroupNav groups={groups} currentId="g2" />)
    const button = screen.getByRole('button', {
      name: /Groups:\s*Apartment 4B/,
    })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(
      document.getElementById(button.getAttribute('aria-controls')!),
    ).not.toHaveClass('hidden')
  })
})
