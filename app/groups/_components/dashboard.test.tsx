import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Ellipsis, Ticket } from 'lucide-react'
import type {
  Balance,
  ExpenseItem,
  Group,
  Member,
  SettlementItem,
} from '@/lib/dashboard/rows'
import { ActivityList, categoryIcon } from './activity-list'
import { BalanceCard } from './balance-card'
import { GroupHeader, MAX_AVATARS } from './group-header'
import { GroupNav } from './group-nav'
import { LedgerProblem } from './ledger-problem'
import { MemberBalances } from './member-balances'

const pathname = vi.hoisted(() => ({ value: '/groups/g2' }))
vi.mock('next/navigation', () => ({ usePathname: () => pathname.value }))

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
  linked: false,
  accountDeleted: false,
  invitePending: false,
  ...extra,
})

const members: Member[] = [
  member('alex', 'Alex Chen', { isYou: true, sortOrder: 0 }),
  member('jordan', 'Jordan Park', { sortOrder: 1 }),
  member('taylor', 'Taylor Kim', { sortOrder: 2 }),
]

// A reconciled balance: net = paid - owed + settledOut - settledIn.
function balance(
  memberId: string,
  { paid = 0n, owed = 0n, settledOut = 0n, settledIn = 0n } = {},
): Balance {
  return {
    memberId,
    paid,
    owed,
    settledOut,
    settledIn,
    net: paid - owed + settledOut - settledIn,
  }
}

const map = (...balances: Balance[]) =>
  new Map(balances.map((b) => [b.memberId, b]))

describe('BalanceCard', () => {
  it.each([
    // Trip to Japan: 1,123.04 paid, 756.58 share, 150.00 received.
    [
      { paid: 112304n, owed: 75658n, settledIn: 15000n },
      'You are owed',
      '+$216.46',
    ],
    [{ paid: 1000n, owed: 1500n }, 'You owe', '−$5.00'],
    [{ paid: 1000n, owed: 1000n }, 'You are settled up', '$0.00'],
  ])('%o: words, sign and amount', (parts, words, amount) => {
    render(
      <BalanceCard
        locale="en-US"
        group={group}
        balance={balance('alex', parts)}
      />,
    )
    const card = screen.getByRole('region', { name: 'Your balance' })
    expect(card).toHaveTextContent(words)
    expect(card).toHaveTextContent(amount)
  })

  it('shows what you paid and your share', () => {
    render(
      <BalanceCard
        locale="en-US"
        group={group}
        balance={balance('alex', {
          paid: 112304n,
          owed: 75658n,
          settledIn: 15000n,
        })}
      />,
    )
    const card = screen.getByRole('region', { name: 'Your balance' })
    expect(card).toHaveTextContent('You paid$1,123.04')
    expect(card).toHaveTextContent('Your share$756.58')
  })
})

describe('MemberBalances', () => {
  it('shows each member with their coloured initials (spec 47)', () => {
    const { container } = render(
      <MemberBalances
        locale="en-US"
        group={group}
        members={members}
        balances={map(
          balance('alex', { paid: 300n, owed: 200n }),
          balance('jordan', { paid: 0n, owed: 100n }),
          balance('taylor', { paid: 100n, owed: 100n }),
        )}
      />,
    )
    const avatars = container.querySelectorAll('li > span[aria-hidden="true"]')
    expect([...avatars].map((a) => a.textContent)).toEqual(['AC', 'JP', 'TK'])
    for (const a of avatars) {
      expect(a).toHaveStyle({ backgroundColor: '#6366F1' })
    }
  })

  it('says who owes and who is owed (nets sum to zero)', () => {
    render(
      <MemberBalances
        locale="en-US"
        group={group}
        members={members}
        balances={map(
          balance('alex', { paid: 300n, owed: 200n }),
          balance('jordan', { paid: 0n, owed: 100n }),
          balance('taylor', { paid: 100n, owed: 100n }),
        )}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Alex Chen (you)are owed+$1.00')
    expect(rows[1]).toHaveTextContent('Jordan Parkowes−$1.00')
    expect(rows[2]).toHaveTextContent('Taylor Kimsettled up')
  })

  it('lists a removed member only while they have a balance', () => {
    const gone = member('gone', 'Gone Person', { removed: true })
    const { rerender } = render(
      <MemberBalances
        locale="en-US"
        group={group}
        members={[gone]}
        balances={map(balance('gone'))}
      />,
    )
    expect(screen.queryByText(/Gone Person/)).toBeNull()
    rerender(
      <MemberBalances
        locale="en-US"
        group={group}
        members={[gone]}
        balances={map(balance('gone', { paid: 250n }))}
      />,
    )
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'Gone Person (removed)is owed+$2.50',
    )
  })

  it('refuses a member without a balance instead of showing 0', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() =>
      render(
        <MemberBalances
          locale="en-US"
          group={group}
          members={members}
          balances={map(balance('alex'))}
        />,
      ),
    ).toThrow('No balance for a member')
  })
})

describe('LedgerProblem', () => {
  it('says the balances are unavailable, not zero', () => {
    render(<LedgerProblem />)
    expect(
      screen.getByRole('region', { name: 'Balances unavailable' }),
    ).toHaveTextContent(/don’t add up/)
  })
})

// An equal split of ¥2,400 three ways: ¥800 each; $16.08 → $5.36 each.
const expense: ExpenseItem = {
  kind: 'expense',
  version: 1,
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
    { expenseId: 'e1', memberId: 'jordan', share: 800n, owed: 536n },
    { expenseId: 'e1', memberId: 'gone', share: 800n, owed: 536n },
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
  const withGone = [
    ...members,
    member('gone', 'Gone Person', { removed: true, sortOrder: 3 }),
  ]

  it('offers the CSV of the expenses listed, with the filters, only when there are some (#23)', () => {
    const { rerender } = render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withGone}
        activity={[expense]}
        exportHref="/groups/g/export.csv?from=2024-03-01"
      />,
    )
    const link = screen.getByRole('link', {
      name: 'Download CSV of the 1 expense listed',
    })
    expect(link).toHaveAttribute('href', '/groups/g/export.csv?from=2024-03-01')
    expect(link).toHaveAttribute('download')
    rerender(
      <ActivityList
        locale="en-US"
        group={group}
        members={withGone}
        activity={[]}
        exportHref="/groups/g/export.csv"
      />,
    )
    expect(screen.queryByRole('link', { name: /Download CSV/ })).toBeNull()
  })

  it('shows a foreign expense in both currencies, and its split on open', async () => {
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withGone}
        activity={[expense]}
      />,
    )
    // The first item is the row; the split's own items follow it.
    const row = screen.getAllByRole('listitem')[0]
    expect(row).toHaveTextContent('¥2,400')
    expect(row).toHaveTextContent('converted: ≈ $16.08')
    expect(row).toHaveTextContent('paid by Jordan Park')
    expect(row).toHaveTextContent('Mar 26, 2024')

    await userEvent.click(screen.getByText('Osaka Castle entry'))
    const shares = within(
      screen.getByRole('list', { name: 'Shares' }),
    ).getAllByRole('listitem')
    expect(shares.map((s) => s.textContent)).toEqual([
      'Alex Chen (you)¥800 (converted: ≈ $5.36)',
      'Jordan Park¥800 (converted: ≈ $5.36)',
      'Gone Person¥800 (converted: ≈ $5.36)',
    ])
    expect(row).toHaveTextContent('Not in this split: Taylor Kim')
    expect(row).toHaveTextContent('1 JPY = 0.0067 USD')
    expect(row).toHaveTextContent('Taylor skipped this one')
  })

  it('flags a rate that was outdated when saved, with its source (#12)', async () => {
    const stale: ExpenseItem = {
      ...expense,
      fx: {
        source: 'market',
        providerTs: '2024-03-20T00:00:01+00:00',
        staleAtSave: true,
      },
    }
    const manual: SettlementItem = {
      ...settlement,
      id: 's2',
      currency: 'EUR',
      amount: 2000n,
      groupAmount: 2500n,
      fxRate: '1.25',
      fx: { source: 'manual', providerTs: null, staleAtSave: false },
    }
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withGone}
        activity={[stale, manual, { ...settlement, fx: undefined }]}
      />,
    )
    const [row] = screen.getAllByRole('listitem')
    expect(within(row!).getByText('Outdated rate')).toBeVisible()
    await userEvent.click(screen.getByText('Osaka Castle entry'))
    expect(row).toHaveTextContent(
      '1 JPY = 0.0067 USD1 Japanese Yen equals 0.0067 US Dollar · Market rate of Mar 20, 2024 · outdated when saved',
    )
    const payment = screen
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('€20.00'))!
    expect(payment).toHaveTextContent('converted: ≈ $25.00')
    expect(payment).toHaveTextContent('1 EUR = 1.25 USD')
    expect(payment).toHaveTextContent('· Manual rate')
    expect(within(payment).queryByText('Outdated rate')).toBeNull()
    // Seed rows say so; a group-currency row has no rate line at all.
    expect(screen.getAllByText('Outdated rate')).toHaveLength(1)
  })

  it('after a currency change, a rate reads against the currency it was saved in (#20)', async () => {
    // The group moved USD → EUR. Rows saved before keep their USD quote;
    // a USD row is the old group currency at rate 1: no "1 USD = 1 USD"
    // and never "1 USD = 1 EUR".
    const eur: Group = { ...group, currency: 'EUR' }
    const usdExpense: ExpenseItem = {
      ...expense,
      id: 'e2',
      description: 'Hotel deposit',
      currency: 'USD',
      amount: 10000n,
      groupAmount: 8000n,
      fxRate: '1',
      fxQuote: 'USD',
      splits: [],
    }
    const jpySettlement: SettlementItem = {
      ...settlement,
      id: 's2',
      currency: 'JPY',
      amount: 1500n,
      groupAmount: 804n,
      fxRate: '0.0067',
      fxQuote: 'USD',
    }
    const usdSettlement: SettlementItem = {
      ...settlement,
      id: 's3',
      groupAmount: 12000n,
      fxRate: '1',
      fxQuote: 'USD',
    }
    render(
      <ActivityList
        locale="en-US"
        group={eur}
        members={withGone}
        activity={[
          { ...expense, fxQuote: 'USD' },
          usdExpense,
          jpySettlement,
          usdSettlement,
        ]}
      />,
    )
    await userEvent.click(screen.getByText('Osaka Castle entry'))
    await userEvent.click(screen.getByText('Hotel deposit'))
    const items = screen.getAllByRole('listitem')
    const jpy = items.find((li) =>
      li.textContent?.includes('Osaka Castle entry'),
    )!
    expect(jpy).toHaveTextContent('1 JPY = 0.0067 USD')
    expect(jpy).not.toHaveTextContent('0.0067 EUR')
    // Its amount here is converted at read time, and says so.
    expect(jpy).toHaveTextContent(
      'Converted to EUREuro after a currency change',
    )
    const usd = items.find((li) => li.textContent?.includes('Hotel deposit'))!
    expect(usd).toHaveTextContent('converted: ≈ €80.00')
    expect(usd).not.toHaveTextContent(/1 USD =/)
    expect(usd).toHaveTextContent(
      'Converted to EUREuro after a currency change',
    )
    const paidJpy = items.find((li) => li.textContent?.includes('¥1,500'))!
    expect(paidJpy).toHaveTextContent('1 JPY = 0.0067 USD')
    const paidUsd = items.find((li) => li.textContent?.includes('$150.00'))!
    expect(paidUsd).not.toHaveTextContent(/1 USD =/)
    expect(paidUsd).toHaveTextContent(
      'Converted to EUREuro after a currency change',
    )
    // The four rows saved against USD say so; one saved in EUR does not.
    render(
      <ActivityList
        locale="en-US"
        group={eur}
        members={withGone}
        activity={[
          { ...settlement, id: 's4', currency: 'EUR', fxQuote: 'EUR' },
        ]}
      />,
    )
    expect(
      screen.getAllByText(/after a currency change/, { selector: 'span' }),
    ).toHaveLength(4)
  })

  it('says a seeded rate is sample data (#12)', async () => {
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withGone}
        activity={[
          {
            ...expense,
            fx: { source: 'seed', providerTs: null, staleAtSave: false },
          },
        ]}
      />,
    )
    await userEvent.click(screen.getByText('Osaka Castle entry'))
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(
      '· Sample data',
    )
    expect(screen.queryByText('Outdated rate')).toBeNull()
  })

  it("a past settlement keeps a removed member's name, either way round (spec 43)", () => {
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withGone}
        activity={[
          { ...settlement, id: 's2', from: 'gone', to: 'alex' },
          { ...settlement, id: 's3', from: 'jordan', to: 'gone' },
        ]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Gone Person paid Alex Chen (you)')
    expect(rows[1]).toHaveTextContent('Jordan Park paid Gone Person')
  })

  it('marks settlements and shows no conversion for the group currency', () => {
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={members}
        activity={[settlement]}
      />,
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
        locale="en-US"
        group={group}
        members={withGone}
        activity={[expense, settlement]}
      />,
    )
    expect(screen.getByText('1 expense · 1 settlement')).toBeInTheDocument()
    rerender(
      <ActivityList
        locale="en-US"
        group={group}
        members={members}
        activity={[]}
      />,
    )
    expect(
      screen.getByText('No expenses or settlements yet.'),
    ).toBeInTheDocument()
  })
})

describe('GroupHeader', () => {
  it('shows the total spent and the count of expenses only (spec 48)', () => {
    const second: ExpenseItem = {
      ...expense,
      id: 'e2',
      currency: 'USD',
      amount: 2500n,
      groupAmount: 2500n,
    }
    render(
      <GroupHeader
        locale="en-US"
        group={group}
        members={members}
        activity={[expense, settlement, second]}
      />,
    )
    // $16.08 + $25.00; the $150.00 settlement is not spending.
    const header = screen.getByRole('banner')
    expect(header).toHaveTextContent('$41.08total spent')
    expect(header).toHaveTextContent('2 expenses')
    expect(header).not.toHaveTextContent('$191.08')
  })

  it('one expense reads in the singular', () => {
    render(
      <GroupHeader
        locale="en-US"
        group={group}
        members={members}
        activity={[expense]}
      />,
    )
    expect(screen.getByRole('banner')).toHaveTextContent('1 expense')
    expect(screen.getByRole('banner')).not.toHaveTextContent('1 expenses')
  })
})

describe('GroupHeader avatars (#94)', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      member(`m${i}`, `Person ${String.fromCharCode(65 + i)}`, {
        sortOrder: i,
      }),
    )
  // The avatar stack: the hidden <dd> that overlaps its children.
  const faces = (container: HTMLElement) =>
    [...container.querySelectorAll('dd[aria-hidden="true"]')].find((d) =>
      d.classList.contains('-space-x-1.5'),
    )!

  it(`shows every face up to ${MAX_AVATARS}`, () => {
    const { container } = render(
      <GroupHeader
        locale="en-US"
        group={group}
        members={many(MAX_AVATARS)}
        activity={[]}
      />,
    )
    expect(faces(container).children).toHaveLength(MAX_AVATARS)
    expect(faces(container)).not.toHaveTextContent('+')
  })

  it('past that, the first few and a "+N" chip; every name is in the text', () => {
    const { container } = render(
      <GroupHeader
        locale="en-US"
        group={group}
        members={many(20)}
        activity={[]}
      />,
    )
    const shown = faces(container).children
    expect(shown).toHaveLength(MAX_AVATARS)
    expect(shown[shown.length - 1]).toHaveTextContent(
      `+${20 - (MAX_AVATARS - 1)}`,
    )
    // The chip is text, not a control.
    expect(screen.queryByRole('button', { name: /\+/ })).toBeNull()
    const count = screen.getByText(/^20 members/)
    expect(count).toHaveTextContent(
      `20 members: ${many(20)
        .map((m) => m.name)
        .join(', ')}`,
    )
  })

  it('removed members are neither faces nor names', () => {
    const { container } = render(
      <GroupHeader
        locale="en-US"
        group={group}
        members={[...many(2), member('gone', 'Gone Person', { removed: true })]}
        activity={[]}
      />,
    )
    expect(faces(container).children).toHaveLength(2)
    expect(screen.getByRole('banner')).not.toHaveTextContent('Gone Person')
  })
})

describe('recurring badge (spec 85)', () => {
  it('marks a recurring expense, and only that one', () => {
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={members}
        activity={[
          { ...expense, recurring: 'monthly' },
          { ...expense, id: 'e3' },
        ]}
      />,
    )
    expect(screen.getAllByText('Repeats monthly')).toHaveLength(1)
  })
})

describe('categoryIcon', () => {
  it('maps the predefined names', () => {
    expect(categoryIcon('ticket')).toBe(Ticket)
  })

  it.each([
    'constructor',
    '__proto__',
    'toString',
    'hasOwnProperty',
    'unknown',
  ])('falls back for %s (no inherited properties)', (name) => {
    expect(categoryIcon(name)).toBe(Ellipsis)
  })
})

describe('GroupNav', () => {
  const groups = [
    { ...group, yourNet: 21646n },
    { ...group, id: 'g2', name: 'Apartment 4B', yourNet: -100n },
    { ...group, id: 'g3', name: 'Birthday', yourNet: 0n },
    { ...group, id: 'g4', name: 'Broken', yourNet: null },
  ]

  beforeEach(() => {
    pathname.value = '/groups/g2'
  })

  const links = () =>
    within(screen.getByRole('navigation', { name: 'Groups' })).getAllByRole(
      'link',
      {
        hidden: true,
      },
    )

  it('marks the open group with aria-current and states each net in words', () => {
    render(<GroupNav locale="en-US" groups={groups} />)
    expect(links().map((l) => l.getAttribute('aria-current'))).toEqual([
      null,
      'page',
      null,
      null,
      null,
      null,
    ])
    expect(links()[4]).toHaveAttribute('href', '/groups/new')
    expect(links()[4]).toHaveAccessibleName('New group')
    expect(links()[5]).toHaveAttribute('href', '/settings')
    expect(links()[5]).toHaveAccessibleName('Settings')
    expect(links()[0]).toHaveTextContent('you are owed +$216.46')
    expect(links()[1]).toHaveTextContent('you owe −$1.00')
    expect(links()[2]).toHaveTextContent('settled up $0.00')
    expect(links()[3]).toHaveTextContent('balance unavailable')
    expect(links()[3]).not.toHaveTextContent('$')
    expect(links()[1]).toHaveAttribute('href', '/groups/g2')
  })

  it("formats each net in the page's locale (#27)", () => {
    render(<GroupNav locale="de-DE" groups={groups} />)
    expect(links()[0]).toHaveTextContent(/you are owed \+216,46\s\$/)
  })

  it('matches an upper-case UUID in the URL', () => {
    const id = '591e30b5-c2c0-4c23-b9fd-609c2b5c7eba'
    pathname.value = `/groups/${id.toUpperCase()}`
    render(<GroupNav locale="en-US" groups={[{ ...group, id, yourNet: 0n }]} />)
    expect(links()[0]).toHaveAttribute('aria-current', 'page')
  })

  it('choosing a group closes the list and returns focus to the button', async () => {
    render(<GroupNav locale="en-US" groups={groups} />)
    const button = screen.getByRole('button', {
      name: /Groups:\s*Apartment 4B/,
    })
    await userEvent.click(button)
    const link = screen.getByRole('link', { name: /Birthday/ })
    // Navigation itself is Next's; here only the click matters.
    link.addEventListener('click', (e) => e.preventDefault())
    link.focus()
    await userEvent.keyboard('{Enter}')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
  })

  it('opens the mobile disclosure, and a new URL closes it', async () => {
    const { rerender } = render(<GroupNav locale="en-US" groups={groups} />)
    const button = screen.getByRole('button', {
      name: /Groups:\s*Apartment 4B/,
    })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(
      document.getElementById(button.getAttribute('aria-controls')!),
    ).not.toHaveClass('hidden')

    pathname.value = '/groups/g3'
    rerender(<GroupNav locale="en-US" groups={groups} />)
    expect(
      screen.getByRole('button', { name: /Groups:\s*Birthday/ }),
    ).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('a deleted account (#28)', () => {
  // delete_account_data keeps the member, name only: not removed.
  const withDeleted = [
    ...members.filter((m) => m.id !== 'taylor'),
    member('taylor', 'Taylor Kim', { accountDeleted: true, sortOrder: 2 }),
  ]
  const theirs: ExpenseItem = {
    ...expense,
    payerId: 'taylor',
    splits: [
      { expenseId: 'e1', memberId: 'alex', share: 1200n, owed: 804n },
      { expenseId: 'e1', memberId: 'taylor', share: 1200n, owed: 804n },
    ],
  }

  it('marks them as payer, in the shares and as not in the split', async () => {
    const { rerender } = render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withDeleted}
        activity={[theirs]}
      />,
    )
    const row = screen.getAllByRole('listitem')[0]
    expect(row).toHaveTextContent('paid by Taylor Kim (deleted account)')
    await userEvent.click(screen.getByText('Osaka Castle entry'))
    const shares = within(
      screen.getByRole('list', { name: 'Shares' }),
    ).getAllByRole('listitem')
    expect(shares.map((s) => s.textContent)).toEqual([
      'Alex Chen (you)¥1,200 (converted: ≈ $8.04)',
      'Taylor Kim (deleted account)¥1,200 (converted: ≈ $8.04)',
    ])

    rerender(
      <ActivityList
        locale="en-US"
        group={group}
        members={withDeleted}
        activity={[expense]}
      />,
    )
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(
      'Not in this split: Taylor Kim (deleted account)',
    )
  })

  it('marks them on a settlement, either way round', () => {
    render(
      <ActivityList
        locale="en-US"
        group={group}
        members={withDeleted}
        activity={[
          { ...settlement, id: 's2', from: 'taylor', to: 'alex' },
          { ...settlement, id: 's3', from: 'jordan', to: 'taylor' },
        ]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent(
      'Taylor Kim (deleted account) paid Alex Chen (you)',
    )
    expect(rows[1]).toHaveTextContent(
      'Jordan Park paid Taylor Kim (deleted account)',
    )
  })

  it('marks them in the member balances, removed or not', () => {
    const { rerender } = render(
      <MemberBalances
        locale="en-US"
        group={group}
        members={withDeleted}
        balances={map(
          balance('alex', { paid: 300n, owed: 200n }),
          balance('jordan', { paid: 0n, owed: 100n }),
          balance('taylor'),
        )}
      />,
    )
    const list = screen.getByRole('region', { name: 'Member balances' })
    expect(within(list).getAllByRole('listitem')[2]).toHaveTextContent(
      'Taylor Kim (deleted account)settled up',
    )

    const removed = withDeleted.map((m) =>
      m.id === 'taylor' ? { ...m, removed: true } : m,
    )
    rerender(
      <MemberBalances
        locale="en-US"
        group={group}
        members={removed}
        balances={map(
          balance('alex', { paid: 300n, owed: 200n }),
          balance('jordan', { paid: 0n, owed: 200n }),
          balance('taylor', { owed: 0n, paid: 100n }),
        )}
      />,
    )
    expect(within(list).getAllByRole('listitem')[2]).toHaveTextContent(
      'Taylor Kim (deleted account) (removed)',
    )
  })

  it('names them, marked, in the header’s member list', () => {
    render(
      <GroupHeader
        locale="en-US"
        group={group}
        members={withDeleted}
        activity={[]}
      />,
    )
    expect(screen.getByRole('banner')).toHaveTextContent(
      '3 members: Alex Chen, Jordan Park, Taylor Kim (deleted account)',
    )
  })
})
