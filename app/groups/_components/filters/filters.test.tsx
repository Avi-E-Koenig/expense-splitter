import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_FILTERS } from '@/lib/dashboard/filters'
import type { ExpenseItem, Group } from '@/lib/dashboard/rows'
import { SpendingBreakdown } from '../spending-breakdown'
import { FilterPanel, RANGE_ERROR_ID } from './filter-panel'

const nav = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => '/groups/g1',
}))

beforeEach(() => {
  nav.push.mockClear()
  window.history.replaceState(null, '', '/groups/g1')
})

const categories = ['Food & Drink', 'Transport', 'Gear']
const members = [
  { id: 'alex', name: 'Alex (you)' },
  { id: 'sam', name: 'Sam' },
]

type Props = Parameters<typeof FilterPanel>[0]

function panel(props: Partial<Props> = {}): Props {
  return {
    categories,
    members,
    filters: DEFAULT_FILTERS,
    rangeError: false,
    chips: [],
    clearHref: null,
    message: 'All 13 expenses, $1,000.00',
    ...props,
  }
}

function form(props: Partial<Props> = {}) {
  return render(<FilterPanel {...panel(props)} />)
}

describe('FilterPanel: form', () => {
  it('navigates to the canonical URL for the chosen filters', async () => {
    const user = userEvent.setup()
    form()
    await user.selectOptions(screen.getByLabelText('Category'), 'Food & Drink')
    await user.type(screen.getByLabelText('From'), '2024-03-01')
    await user.type(screen.getByLabelText('To'), '2024-03-31')
    await user.selectOptions(screen.getByLabelText('Member'), 'Alex (you)')
    await user.selectOptions(screen.getByLabelText('Member’s part'), 'Paid')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(nav.push).toHaveBeenCalledWith(
      '/groups/g1?category=Food+%26+Drink&from=2024-03-01&to=2024-03-31&member=alex&role=payer',
      { scroll: false },
    )
  })

  it('leaves out empty fields and a role without a member', async () => {
    const user = userEvent.setup()
    form()
    await user.selectOptions(screen.getByLabelText('Member’s part'), 'Paid')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(nav.push).toHaveBeenCalledWith('/groups/g1', { scroll: false })
  })

  it('keeps the open add-expense sheet in the URL', async () => {
    window.history.replaceState(null, '', '/groups/g1?add=expense')
    const user = userEvent.setup()
    form()
    await user.selectOptions(screen.getByLabelText('Category'), 'Gear')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(nav.push).toHaveBeenCalledWith(
      '/groups/g1?add=expense&category=Gear',
      { scroll: false },
    )
  })

  it('shows the current filters', () => {
    form({
      filters: {
        category: 'Gear',
        from: '2024-01-01',
        to: null,
        member: 'sam',
        role: 'participant',
      },
    })
    expect(screen.getByLabelText('Category')).toHaveValue('Gear')
    expect(screen.getByLabelText('From')).toHaveValue('2024-01-01')
    expect(screen.getByLabelText('To')).toHaveValue('')
    expect(screen.getByLabelText('Member')).toHaveValue('sam')
    expect(screen.getByLabelText('Member’s part')).toHaveValue('participant')
  })

  it('lists custom categories with the predefined ones', () => {
    form()
    const options = within(screen.getByLabelText('Category'))
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(options).toEqual(['All categories', ...categories])
  })

  it('explains an inverted range on both date fields', () => {
    form({ rangeError: true })
    const message = screen.getByText(/start date is after the end date/)
    expect(message).toHaveAttribute('id', RANGE_ERROR_ID)
    for (const name of ['From', 'To']) {
      const field = screen.getByLabelText(name)
      expect(field).toHaveAttribute('aria-invalid', 'true')
      expect(field).toHaveAccessibleDescription(message.textContent!)
    }
  })

  it('offers Clear only while filtering', () => {
    form()
    expect(screen.queryByRole('link', { name: 'Clear filters' })).toBeNull()
  })

  it('links Clear to the unfiltered URL', () => {
    form({ clearHref: '/groups/g1?add=expense' })
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute(
      'href',
      '/groups/g1?add=expense',
    )
  })
})

describe('FilterPanel: chips, result and focus', () => {
  const food = { ...DEFAULT_FILTERS, category: 'Food & Drink' }

  it('gives each active filter a Remove link', () => {
    form({
      filters: food,
      clearHref: '/groups/g1?add=expense',
      chips: [
        {
          key: 'category',
          label: 'Food & Drink',
          href: '/groups/g1?add=expense',
        },
      ],
    })
    const list = screen.getByRole('list', { name: 'Active filters' })
    expect(
      within(list).getByRole('link', { name: 'Remove Food & Drink' }),
    ).toHaveAttribute('href', '/groups/g1?add=expense')
  })

  it('shows the result but does not announce it on load', () => {
    form()
    expect(screen.getByText('All 13 expenses, $1,000.00')).toBeVisible()
    expect(
      screen.getByRole('status', { name: 'Filter results' }),
    ).toBeEmptyDOMElement()
  })

  it('announces a changed result', () => {
    const { rerender } = form()
    rerender(
      <FilterPanel
        {...panel({ filters: food, message: '2 expenses · Gear' })}
      />,
    )
    expect(
      screen.getByRole('status', { name: 'Filter results' }),
    ).toHaveTextContent('2 expenses · Gear')
  })

  it('keeps focus on Apply across the navigation (no remount)', async () => {
    const user = userEvent.setup()
    const { rerender } = form()
    await user.selectOptions(screen.getByLabelText('Category'), 'Food & Drink')
    const apply = screen.getByRole('button', { name: 'Apply filters' })
    await user.click(apply)
    rerender(
      <FilterPanel {...panel({ filters: food, message: '4 expenses' })} />,
    )
    expect(screen.getByRole('button', { name: 'Apply filters' })).toBe(apply)
    expect(apply).toHaveFocus()
    expect(screen.getByLabelText('Category')).toHaveValue('Food & Drink')
  })

  it('stays open, with focus on Apply, after Apply clears every filter', async () => {
    const user = userEvent.setup()
    const food = { ...DEFAULT_FILTERS, category: 'Gear' }
    const { rerender, container } = form({
      filters: food,
      clearHref: '/groups/g1',
    })
    const details = container.querySelector('details')!
    expect(details).toHaveAttribute('open')
    await user.selectOptions(screen.getByLabelText('Category'), '')
    const apply = screen.getByRole('button', { name: 'Apply filters' })
    await user.click(apply)
    rerender(<FilterPanel {...panel()} />)
    expect(details).toHaveAttribute('open')
    expect(apply).toHaveFocus()
  })

  it('focuses From after submitting an inverted range', async () => {
    const user = userEvent.setup()
    const { rerender } = form()
    await user.type(screen.getByLabelText('From'), '2024-03-25')
    await user.type(screen.getByLabelText('To'), '2024-03-20')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    const inverted = {
      ...DEFAULT_FILTERS,
      from: '2024-03-25',
      to: '2024-03-20',
    }
    rerender(
      <FilterPanel {...panel({ filters: inverted, rangeError: true })} />,
    )
    expect(screen.getByLabelText('From')).toHaveFocus()
  })

  it('moves focus to the result after removing a chip, and re-syncs the fields', async () => {
    const user = userEvent.setup()
    const { rerender } = form({
      filters: food,
      clearHref: '/groups/g1',
      chips: [{ key: 'category', label: 'Food & Drink', href: '/groups/g1' }],
    })
    await user.click(screen.getByRole('link', { name: 'Remove Food & Drink' }))
    rerender(<FilterPanel {...panel({ message: 'All 13 expenses' })} />)
    expect(screen.getByText('All 13 expenses')).toHaveFocus()
    expect(screen.getByLabelText('Category')).toHaveValue('')
    // Focus reads it; the live region doesn't repeat it.
    expect(
      screen.getByRole('status', { name: 'Filter results' }),
    ).toBeEmptyDOMElement()
  })
})

const group: Group = {
  id: 'g1',
  name: 'Trip',
  description: null,
  currency: 'USD',
  createdAt: '2024-03-15T09:00:00Z',
}

function expense(name: string, icon: string, groupAmount: bigint) {
  return { category: { name, icon }, groupAmount } as ExpenseItem
}

describe('SpendingBreakdown', () => {
  it('lists every category with its total and share, and the total', () => {
    render(
      <SpendingBreakdown
        locale="en-US"
        group={group}
        expenses={[
          expense('Food & Drink', 'utensils', 3000n),
          expense('Visa fees', 'stamp', 1000n),
        ]}
        emptyMessage="No expenses yet."
      />,
    )
    const list = screen.getByRole('list', {
      name: 'Category totals, in USD',
    })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Food & Drink1 expense$30.0075%', 'Visa fees1 expense$10.0025%'])
    expect(screen.getByText('Total').parentElement).toHaveTextContent(
      'Total$40.00',
    )
  })

  it('says so when nothing matches', () => {
    render(
      <SpendingBreakdown
        locale="en-US"
        group={group}
        expenses={[]}
        emptyMessage="Nothing matches these filters."
      />,
    )
    expect(screen.getByText('Nothing matches these filters.')).toBeVisible()
    expect(screen.queryByRole('list')).toBeNull()
  })
})
