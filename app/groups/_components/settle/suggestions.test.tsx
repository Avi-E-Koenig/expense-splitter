import { writeFileSync } from 'node:fs'
import { ledgerSummary } from '@/lib/dashboard/activity-page'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  ActivityItem,
  Balance,
  ExpenseItem,
  Group,
  Member,
} from '@/lib/dashboard/rows'
import { memberName } from '@/lib/dashboard/present'
import type { SettleContext } from '@/lib/settlements/types'
import { SettleProvider } from './settle-provider'
import { SettleSheet } from './settle-sheet'
import { SettleSuggestions } from './suggestions'

const nav = vi.hoisted(() => ({
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: nav.push,
    replace: nav.replace,
    refresh: nav.refresh,
  }),
  usePathname: () => '/groups/g1',
  useSearchParams: () => new URLSearchParams(nav.search),
}))
vi.mock('@/app/groups/[id]/settle-actions', () => ({
  recordSettlementAction: vi.fn(),
}))

beforeEach(() => {
  nav.search = ''
  vi.clearAllMocks()
  localStorage.clear()
})

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OLIVIA, BEN, CHLOE] = [id(1), id(2), id(3)]
const group: Group = {
  id: id(800),
  name: 'Birthday',
  description: null,
  currency: 'USD',
  createdAt: '2024-02-10T00:00:00Z',
}
const members: Member[] = [
  {
    id: OLIVIA,
    name: 'Olivia',
    color: '#000',
    sortOrder: 0,
    removed: false,
    isYou: true,
    linked: false,
    accountDeleted: false,
    invitePending: false,
  },
  {
    id: BEN,
    name: 'Ben',
    color: '#000',
    sortOrder: 1,
    removed: false,
    isYou: false,
    linked: false,
    accountDeleted: false,
    invitePending: false,
  },
  {
    id: CHLOE,
    name: 'Chloe',
    color: '#000',
    sortOrder: 2,
    removed: false,
    isYou: false,
    linked: false,
    accountDeleted: false,
    invitePending: false,
  },
]

function expense(
  n: number,
  payerId: string,
  owed: Record<string, bigint>,
): ExpenseItem {
  const total = Object.values(owed).reduce((a, b) => a + b, 0n)
  return {
    kind: 'expense',
    id: id(100 + n),
    description: `e${n}`,
    payerId,
    occurredOn: '2024-02-12',
    createdAt: '2024-02-12T10:00:00Z',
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
      expenseId: id(100 + n),
      memberId,
      share: v,
      owed: v,
    })),
  }
}

function balancesOf(activity: ActivityItem[]): Map<string, Balance> {
  const out = new Map<string, Balance>(
    members.map((m) => [
      m.id,
      {
        memberId: m.id,
        paid: 0n,
        owed: 0n,
        settledOut: 0n,
        settledIn: 0n,
        net: 0n,
      },
    ]),
  )
  for (const item of activity) {
    if (item.kind === 'expense') {
      out.get(item.payerId)!.paid += item.groupAmount
      for (const s of item.splits) out.get(s.memberId)!.owed += s.owed
    } else {
      out.get(item.from)!.settledOut += item.groupAmount
      out.get(item.to)!.settledIn += item.groupAmount
    }
  }
  for (const b of out.values())
    b.net = b.paid - b.owed + b.settledOut - b.settledIn
  return out
}

// A chain: Chloe owes Ben $10, Ben owes Olivia $10, and Ben owes 50¢ more.
const chain: ActivityItem[] = [
  expense(1, OLIVIA, { [BEN]: 1000n }),
  expense(2, BEN, { [CHLOE]: 1000n }),
  expense(3, OLIVIA, { [BEN]: 50n }),
]

function Page({
  activity,
  people = members,
  smallBalanceMinor = 100n,
}: {
  activity: ActivityItem[]
  people?: Member[]
  smallBalanceMinor?: bigint | null
}) {
  const balances = balancesOf(activity)
  const ctx: SettleContext = {
    userId: id(900),
    groupId: group.id,
    currency: 'USD',
    meId: OLIVIA,
    today: '2026-12-15',
    // As the page builds it: names carry the #28 mark.
    members: people.map((m) => ({
      id: m.id,
      name: memberName(m),
      order: m.sortOrder,
      removed: false,
      net: balances.get(m.id)!.net,
    })),
  }
  return (
    <SettleProvider ctx={ctx} knownSettlementIds={[]} ledgerRevision="1">
      <SettleSuggestions
        group={group}
        members={people}
        balances={balances}
        {...ledgerSummary(activity)}
        smallBalanceMinor={smallBalanceMinor}
      />
      <SettleSheet />
    </SettleProvider>
  )
}

const section = () =>
  screen.getByRole('region', { name: 'Suggested settlements' })

describe('settle-up suggestions', () => {
  it('marks a deleted account in the suggestion (#28)', () => {
    const people = members.map((m) =>
      m.id === CHLOE ? { ...m, accountDeleted: true } : m,
    )
    render(<Page activity={chain} people={people} />)
    expect(section()).toHaveTextContent(
      'Chloe (deleted account) pays Olivia (you)',
    )
    expect(
      within(section()).getByRole('button', {
        name: 'Record: Chloe (deleted account) pays Olivia (you) $10.00',
      }),
    ).toBeVisible()
  })

  it('marks a deleted account in the payment form’s choices (#28)', () => {
    nav.search = `add=settlement&settleFrom=${CHLOE}&settleTo=${OLIVIA}`
    const people = members.map((m) =>
      m.id === CHLOE ? { ...m, accountDeleted: true } : m,
    )
    render(<Page activity={chain} people={people} />)
    const from = screen.getByLabelText('From (who paid)')
    expect(
      within(from).getByRole('option', { selected: true }),
    ).toHaveTextContent(/^Chloe \(deleted account\): /)
  })

  it('suggests what squares the group; Record opens the form for that pair and amount', async () => {
    const user = userEvent.setup()
    render(<Page activity={chain} />)
    const card = within(section()).getByRole('button', {
      name: 'Record: Chloe pays Olivia (you) $10.00',
    })
    await user.click(card)
    expect(nav.push).toHaveBeenCalledWith(
      `/groups/g1?add=settlement&settleFrom=${CHLOE}&settleTo=${OLIVIA}&settleAmount=1000`,
      { scroll: false },
    )
  })

  it('keeps a balance under $1 apart, still recordable', () => {
    render(<Page activity={chain} />)
    expect(within(section()).getByText('Small balances left')).toBeVisible()
    expect(
      within(section()).getByRole('button', {
        name: 'Record: Ben pays Olivia (you) $0.50',
      }),
    ).toBeVisible()
  })

  it('says the threshold it was given, in the group currency (#123)', () => {
    render(<Page activity={chain} smallBalanceMinor={86n} />)
    expect(within(section()).getByText(/Under \$0\.86 each/)).toBeVisible()
  })

  it('shows every balance as a suggestion when there is no threshold (no fresh rate, #123)', () => {
    render(<Page activity={chain} smallBalanceMinor={null} />)
    expect(
      within(section()).queryByText('Small balances left'),
    ).not.toBeInTheDocument()
    expect(
      within(section()).getByRole('button', {
        name: 'Record: Ben pays Olivia (you) $0.50',
      }),
    ).toBeVisible()
  })

  it('compares with direct debts, with the text beside the picture', () => {
    render(<Page activity={chain} />)
    expect(section()).toHaveTextContent(
      'Direct debts after netting and cycle cancellation: 2 payments → complete settlement plan: 2 payments (small balances included). No fewer payments than paying directly.',
    )
    const pictures = within(section()).getAllByRole('img', {
      name: 'Who pays whom, as arrows',
    })
    expect(pictures).toHaveLength(2)
    expect(pictures[0]).toHaveAccessibleDescription(/Chloe → Ben \$10\.00/)
  })

  it('claims fewer payments only when there are', () => {
    const plain = chain.slice(0, 2)
    render(<Page activity={plain} />)
    expect(section()).toHaveTextContent(
      'Direct debts after netting and cycle cancellation: 2 payments → complete settlement plan: 1 payment. 1 payment fewer.',
    )
  })

  it('explains each net', async () => {
    const user = userEvent.setup()
    render(<Page activity={chain} />)
    await user.click(within(section()).getByText('How we got this'))
    expect(section()).toHaveTextContent(
      'Ben: paid $10.00 − share $10.50 + paid back $0.00 − received $0.00 = owes $0.50',
    )
  })

  it('a settled group celebrates, and announces it only when it happens', () => {
    const square: ActivityItem[] = [expense(1, OLIVIA, { [OLIVIA]: 500n })]
    const { rerender } = render(<Page activity={square} />)
    expect(within(section()).getByText('All settled up!')).toBeVisible()
    // On load: shown, not announced.
    const live = () => document.querySelector('[aria-live="polite"]')
    expect(live()?.textContent).toBe('')

    rerender(<Page activity={chain} />)
    expect(within(section()).queryByText('All settled up!')).toBeNull()
    rerender(<Page activity={square} />)
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      'All settled up! Nobody owes anyone in this group.',
    )
  })

  it('shows nothing for a group with no activity', () => {
    render(<Page activity={[]} />)
    expect(
      screen.queryByRole('region', { name: 'Suggested settlements' }),
    ).toBeNull()
  })
})

describe('the settleAmount prefill', () => {
  const opened = (amount: string) =>
    `add=settlement&settleFrom=${CHLOE}&settleTo=${OLIVIA}&settleAmount=${amount}`

  it('prefills a valid suggested amount', () => {
    nav.search = opened('600')
    render(<Page activity={chain} />)
    expect(screen.getByLabelText('Amount')).toHaveValue('6.00')
  })

  it.each(['1001', 'abc', '-5', '10.00'])(
    'drops %j (stale or malformed) silently for the cap',
    (raw) => {
      nav.search = opened(raw)
      render(<Page activity={chain} />)
      expect(screen.getByLabelText('Amount')).toHaveValue('10.00')
    },
  )

  it('falls back to the cap once the balances no longer allow it', () => {
    nav.search = opened('1000')
    const { rerender } = render(<Page activity={chain} />)
    expect(screen.getByLabelText('Amount')).toHaveValue('10.00')
    // Chloe owes only $4 now.
    rerender(
      <Page
        activity={[
          ...chain,
          {
            kind: 'settlement',
            id: id(300),
            from: CHLOE,
            to: OLIVIA,
            occurredOn: '2024-02-13',
            createdAt: '2024-02-13T00:00:00Z',
            amount: 600n,
            currency: 'USD',
            groupAmount: 600n,
            note: null,
          },
        ]}
      />,
    )
    expect(screen.getByLabelText('Amount')).toHaveValue('4.00')
  })
})

describe('the pictures at a full group', () => {
  it('20 members: circles apart, every arrow pointing from payer to payee', () => {
    const many: Member[] = Array.from({ length: 20 }, (_, i) => ({
      id: id(i + 1),
      name: `Member ${String.fromCharCode(65 + i)}`,
      color: '#000',
      sortOrder: i,
      removed: false,
      isYou: i === 0,
      linked: false,
      accountDeleted: false,
      invitePending: false,
    }))
    // Everyone owes their neighbour: arrows between the closest nodes.
    const activity: ActivityItem[] = many.map((m, i) =>
      expense(i, many[(i + 1) % 20]!.id, { [m.id]: 1000n + BigInt(i) }),
    )
    const balances = new Map<string, Balance>(
      many.map((m) => [
        m.id,
        {
          memberId: m.id,
          paid: 0n,
          owed: 0n,
          settledOut: 0n,
          settledIn: 0n,
          net: 0n,
        },
      ]),
    )
    for (const item of activity) {
      if (item.kind !== 'expense') continue
      balances.get(item.payerId)!.paid += item.groupAmount
      for (const sp of item.splits) balances.get(sp.memberId)!.owed += sp.owed
    }
    for (const b of balances.values()) b.net = b.paid - b.owed
    const { container } = render(
      <SettleSuggestions
        group={group}
        members={many}
        balances={balances}
        {...ledgerSummary(activity)}
        smallBalanceMinor={100n}
      />,
    )
    const svg = container.querySelector('svg[role="img"]')!
    const circles = [...svg.querySelectorAll('circle')].map((c) => ({
      x: Number(c.getAttribute('cx')),
      y: Number(c.getAttribute('cy')),
      r: Number(c.getAttribute('r')),
    }))
    expect(circles).toHaveLength(20)
    for (const a of circles)
      for (const b of circles)
        if (a !== b)
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r)
    const at = (memberId: string) =>
      circles[many.findIndex((m) => m.id === memberId)]!
    const lines = [...svg.querySelectorAll('line')]
    // The ring is a cycle: cancellation drops its smallest debt.
    expect(lines).toHaveLength(19)
    for (const l of lines) {
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((k) =>
        Number(l.getAttribute(k)),
      )
      const a = at(l.getAttribute('data-from')!)
      const b = at(l.getAttribute('data-to')!)
      expect(
        (x2! - x1!) * (b.x - a.x) + (y2! - y1!) * (b.y - a.y),
      ).toBeGreaterThan(0)
    }
    // For the visual check: the rendered picture.
    if (process.env.DUMP_SVG) {
      writeFileSync(process.env.DUMP_SVG, svg.outerHTML)
    }
  })
})
