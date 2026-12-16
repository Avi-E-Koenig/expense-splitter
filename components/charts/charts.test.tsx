import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  categoryBreakdown,
  memberContributions,
  spendingOverTime,
} from '@/lib/charts/shape'
import type { ChartExpense, ChartMember } from '@/lib/charts/types'
import { CategoryDonut } from './category-donut'
import { MemberChart } from './member-chart'
import { categoryColor } from './palette'
import { SpendingChart } from './spending-chart'

const members: ChartMember[] = [
  { id: 'a', name: 'Alex', removed: false },
  { id: 'b', name: 'Blair', removed: false },
]

const expense = (
  occurredOn: string,
  amount: bigint,
  category: string,
  payerId = 'a',
): ChartExpense => ({
  kind: 'expense',
  id: `${occurredOn}-${category}-${amount}`,
  payerId,
  occurredOn,
  groupAmount: amount,
  category: { name: category, icon: 'tag' },
  splits: [
    { memberId: 'a', owed: amount / 2n },
    { memberId: 'b', owed: amount - amount / 2n },
  ],
})

const expenses = [
  expense('2024-03-01', 12000n, 'Food'),
  expense('2024-03-02', 4550n, 'Transport', 'b'),
  expense('2024-03-03', 3000n, 'Food'),
]

describe('SpendingChart', () => {
  const series = spendingOverTime(expenses)

  it('is a captioned figure with a text summary', () => {
    render(<SpendingChart series={series} currency="USD" />)
    const figure = screen.getByRole('figure', { name: 'Spending over time' })
    expect(figure).toHaveTextContent(
      '$195.50 across 3 expenses. Highest day: Mar 1, 2024, $120.00.',
    )
  })

  it('names every point and roves focus with the arrow keys', async () => {
    const user = userEvent.setup()
    render(<SpendingChart series={series} currency="USD" />)
    const points = within(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).getAllByRole('img')
    expect(points.map((p) => p.getAttribute('aria-label'))).toEqual([
      'Mar 1, 2024, $120.00 · 1 expense',
      'Mar 2, 2024, $45.50 · 1 expense',
      'Mar 3, 2024, $30.00 · 1 expense',
    ])
    // One tab stop.
    expect(points.map((p) => p.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
      '-1',
    ])

    await user.tab()
    expect(points[0]).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(points[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(points[2]).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(points[2]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(points[0]).toHaveFocus()
    expect(points[0]).toHaveAttribute('tabindex', '0')
  })

  it('shows a tooltip on focus and hides it on Escape', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <SpendingChart series={series} currency="USD" />,
    )
    const tooltip = () =>
      container.querySelector('[aria-hidden="true"].absolute')
    await user.tab()
    expect(tooltip()).toHaveTextContent('Mar 1, 2024$120.00 · 1 expense')
    await user.keyboard('{Escape}')
    expect(tooltip()).toBeNull()
  })

  it('dismisses a hover tooltip with Escape when no mark has focus', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <SpendingChart series={series} currency="USD" />,
    )
    const tooltip = () =>
      container.querySelector('[aria-hidden="true"].absolute')
    const [first] = within(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).getAllByRole('img')
    await user.hover(first)
    expect(tooltip()).toHaveTextContent('Mar 1, 2024')
    expect(document.activeElement).toBe(document.body)
    await user.keyboard('{Escape}')
    expect(tooltip()).toBeNull()
  })

  it('keeps a hover tooltip open while the pointer moves onto it', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <SpendingChart series={series} currency="USD" />,
    )
    const tooltip = () =>
      container.querySelector<HTMLElement>('[aria-hidden="true"].absolute')
    const [first] = within(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).getAllByRole('img')
    await user.hover(first)
    await user.hover(tooltip()!)
    await new Promise((r) => setTimeout(r, 300))
    expect(tooltip()).toHaveTextContent('Mar 1, 2024')

    await user.unhover(tooltip()!)
    await waitFor(() => expect(tooltip()).toBeNull())
  })

  it('restores the focused tooltip after hovering another mark', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <SpendingChart series={series} currency="USD" />,
    )
    const tooltip = () =>
      container.querySelector('[aria-hidden="true"].absolute')
    const points = within(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).getAllByRole('img')
    await user.tab()
    expect(points[0]).toHaveFocus()
    expect(tooltip()).toHaveTextContent('Mar 1, 2024')

    await user.hover(points[2])
    expect(tooltip()).toHaveTextContent('Mar 3, 2024')
    await user.unhover(points[2])
    await waitFor(() => expect(tooltip()).toHaveTextContent('Mar 1, 2024'))
    expect(points[0]).toHaveFocus()

    // Once dismissed, it stays hidden after another hover, until focus moves.
    await user.keyboard('{Escape}')
    expect(tooltip()).toBeNull()
    await user.hover(points[2])
    expect(tooltip()).toHaveTextContent('Mar 3, 2024')
    await user.unhover(points[2])
    await waitFor(() => expect(tooltip()).toBeNull())
    await user.keyboard('{ArrowRight}')
    expect(tooltip()).toHaveTextContent('Mar 2, 2024')
  })

  it('follows keyboard focus while the pointer rests on another mark', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <SpendingChart series={series} currency="USD" />,
    )
    const tooltip = () =>
      container.querySelector('[aria-hidden="true"].absolute')
    const points = within(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).getAllByRole('img')
    await user.hover(points[2])
    await user.tab()
    expect(points[0]).toHaveFocus()
    // The pointer hasn't moved; arrows still move the tooltip with focus.
    await user.keyboard('{ArrowRight}')
    expect(points[1]).toHaveFocus()
    expect(tooltip()).toHaveTextContent('Mar 2, 2024')
    await user.keyboard('{Home}')
    expect(tooltip()).toHaveTextContent('Mar 1, 2024')
  })

  it('shows the focused mark on Tab entry while the pointer rests elsewhere', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <SpendingChart series={series} currency="USD" />,
    )
    const tooltip = () =>
      container.querySelector('[aria-hidden="true"].absolute')
    const points = within(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).getAllByRole('img')
    await user.hover(points[2])
    expect(tooltip()).toHaveTextContent('Mar 3, 2024')
    await user.tab()
    expect(points[0]).toHaveFocus()
    expect(tooltip()).toHaveTextContent('Mar 1, 2024')
  })

  it('shows the same data as a table on request', async () => {
    const user = userEvent.setup()
    render(<SpendingChart series={series} currency="USD" />)
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show as table' }))
    const table = screen.getByRole('table', { name: 'Spending over time' })
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    expect(screen.getByRole('button', { name: 'Hide table' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('says so when nothing matches', () => {
    render(<SpendingChart series={spendingOverTime([])} currency="USD" />)
    expect(screen.getByText('No expenses match these filters.')).toBeVisible()
    expect(screen.queryByRole('group')).toBeNull()
  })
})

describe('CategoryDonut', () => {
  it('names each slice with amount, share and count', () => {
    render(
      <CategoryDonut breakdown={categoryBreakdown(expenses)} currency="USD" />,
    )
    const slices = within(
      screen.getByRole('group', { name: 'Categories' }),
    ).getAllByRole('img')
    expect(slices.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Food, $150.00 · 76.7% · 2 expenses',
      'Transport, $45.50 · 23.3% · 1 expense',
    ])
    expect(
      screen.getByRole('figure', { name: 'Spending by category' }),
    ).toHaveTextContent('Largest: Food, 76.7%.')
  })

  it('draws nothing for a zero slice and makes its legend row the mark', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <CategoryDonut
        breakdown={categoryBreakdown([
          ...expenses,
          expense('2024-03-04', 0n, 'Gifts'),
        ])}
        currency="USD"
      />,
    )
    const ring = screen.getByRole('group', { name: 'Categories' })
    expect(within(ring).getAllByRole('img')).toHaveLength(2)
    expect(container.querySelectorAll('svg path[fill]')).toHaveLength(2)

    const gifts = screen.getByRole('img', {
      name: 'Gifts, $0.00 · 0% · 1 expense',
    })
    expect(ring).not.toContainElement(gifts)
    await user.tab()
    await user.keyboard('{End}')
    expect(gifts).toHaveFocus()
    // No tooltip for it: the row itself shows the numbers.
    expect(container.querySelector('[aria-hidden="true"].absolute')).toBeNull()
  })

  it('gives a positive slice too small to draw the legend fallback', () => {
    const { container } = render(
      <CategoryDonut
        breakdown={categoryBreakdown([
          expense('2024-03-01', 10n ** 16n, 'Rent'),
          expense('2024-03-02', 1n, 'Gum'),
        ])}
        currency="USD"
      />,
    )
    const ring = screen.getByRole('group', { name: 'Categories' })
    expect(within(ring).getAllByRole('img')).toHaveLength(1)
    expect(container.querySelectorAll('svg path[d=""]')).toHaveLength(0)
    const gum = screen.getByRole('img', {
      name: /^Gum, \$0\.01 · <0\.1% · 1 expense$/,
    })
    expect(ring).not.toContainElement(gum)
    expect(gum).toHaveAttribute('tabindex')
  })

  it('keeps a category’s colour when a filter hides the others', () => {
    const order = ['Food', 'Transport']
    expect(categoryColor('Transport', order)).toBe('var(--series-2)')
    expect(categoryColor('Other', order, true)).toBe('var(--series-other)')
    expect(categoryColor('Unknown', order)).toBe('var(--series-other)')
  })
})

describe('MemberChart', () => {
  it('gives paid and share their own named marks', () => {
    render(
      <MemberChart
        rows={memberContributions(expenses, members)}
        currency="USD"
      />,
    )
    const marks = within(
      screen.getByRole('group', { name: 'Paid and share per member' }),
    ).getAllByRole('img')
    expect(marks.map((m) => m.getAttribute('aria-label'))).toEqual([
      'Alex, Paid $150.00',
      'Alex, Share $97.75',
      'Blair, Paid $45.50',
      'Blair, Share $97.75',
    ])
    expect(
      screen.getByRole('figure', { name: 'Paid vs share' }),
    ).toHaveTextContent('Alex fronted the most')
  })
  it('marks a deleted account in the marks, axis, summary and table (#28)', () => {
    const { container } = render(
      <MemberChart
        rows={memberContributions(expenses, [
          { ...members[0], accountDeleted: true },
          members[1],
        ])}
        currency="USD"
      />,
    )
    const marks = within(
      screen.getByRole('group', { name: 'Paid and share per member' }),
    ).getAllByRole('img')
    expect(marks[0]).toHaveAttribute(
      'aria-label',
      'Alex (deleted account), Paid $150.00',
    )
    expect(marks[2]).toHaveAttribute('aria-label', 'Blair, Paid $45.50')
    const figure = screen.getByRole('figure', { name: 'Paid vs share' })
    expect(figure).toHaveTextContent('Alex (deleted account) fronted the most')
    // The axis label: the name, and the mark on its own line.
    const axis = [...container.querySelectorAll('svg text')].map(
      (t) => t.textContent,
    )
    expect(axis).toContain('Alex(deleted account)')
    expect(axis).toContain('Blair')
    const table = within(figure).getByRole('table', { hidden: true })
    expect(table).toHaveTextContent('Alex (deleted account)$150.00')
  })
})

describe('chart width', () => {
  it('measures a chart that mounts after an empty state', () => {
    const observed: Element[] = []
    const disconnects = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(el: Element) {
          observed.push(el)
        }
        disconnect = disconnects
        unobserve() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500)

    const { rerender } = render(
      <SpendingChart series={spendingOverTime([])} currency="USD" />,
    )
    expect(observed).toHaveLength(0)
    rerender(
      <SpendingChart series={spendingOverTime(expenses)} currency="USD" />,
    )
    expect(observed).toHaveLength(1)
    expect(
      screen.getByRole('group', { name: 'Spending per day' }),
    ).toHaveAttribute('viewBox', '0 0 500 240')

    rerender(<SpendingChart series={spendingOverTime([])} currency="USD" />)
    expect(disconnects).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
