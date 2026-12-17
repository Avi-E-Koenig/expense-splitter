import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ActivityPageOutcome } from '@/app/groups/[id]/activity-actions'
import {
  activityTotals,
  type ActivityTotals,
} from '@/lib/dashboard/activity-page'
import type { ActivityItem, ExpenseItem } from '@/lib/dashboard/rows'
import {
  ActivityPagesProvider,
  LoadMore,
  useActivityPages,
} from './activity-pages'

const nav = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: nav.refresh }),
}))
const action = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<ActivityPageOutcome>>(),
)
vi.mock('@/app/groups/[id]/activity-actions', () => ({
  loadActivityAction: (...a: unknown[]) => action(...a),
}))

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** Row n: newest first means a higher n is older (a lower day). */
function row(n: number): ExpenseItem {
  const day = String(100 - n).padStart(3, '0')
  return {
    kind: 'expense',
    id: id(n),
    description: `Row ${n}`,
    payerId: id(900),
    occurredOn: `2024-01-01`,
    createdAt: `2024-01-01T00:00:00.${day}000+00:00`,
    amount: 100n,
    currency: 'USD',
    groupAmount: 100n,
    fxRate: '1',
    splitType: 'equal',
    recurring: null,
    notes: null,
    category: { name: 'Other', icon: 'ellipsis' },
    splits: [],
    version: 1,
  }
}
const rows = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => row(from + i))

const ok = (
  items: ActivityItem[],
  hasMore: boolean,
  ledgerRevision: string,
  totals: ActivityTotals = { expenses: 60, settlements: 0 },
): ActivityPageOutcome => ({
  status: 'ok',
  items,
  hasMore,
  ledgerRevision,
  totals,
})

/** The list as a page shows it: each row focusable, then LoadMore. */
function List() {
  const pages = useActivityPages()!
  return (
    <section>
      <h2 id="activity" tabIndex={-1}>
        Activity
      </h2>
      <ul>
        {pages.items.map((item) => (
          <li key={item.id} data-row={`${item.kind}:${item.id}`}>
            <button type="button" data-row-focus>
              {(item as ExpenseItem).description}
            </button>
          </li>
        ))}
      </ul>
      <LoadMore
        shown={pages.items.length}
        total={pages.totals.expenses + pages.totals.settlements}
      />
    </section>
  )
}

function Page({
  revision = '5',
  search = '',
  first = rows(1, 25),
}: {
  revision?: string
  search?: string
  first?: ActivityItem[]
}) {
  return (
    <ActivityPagesProvider
      userId={id(900)}
      groupId={id(800)}
      search={search}
      first={first}
      hasMore
      totals={{ expenses: 60, settlements: 0 }}
      ledgerRevision={revision}
    >
      <List />
    </ActivityPagesProvider>
  )
}

const items = () =>
  screen.getAllByRole('listitem').map((li) => li.textContent ?? '')
const live = () => document.querySelector('[aria-live="polite"]')!

/** A promise and the function that settles it. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  action.mockReset()
  nav.refresh.mockReset()
})

describe('ActivityPagesProvider', () => {
  it('Load more appends the next keyset page, announces it and focuses the first new row', async () => {
    action.mockResolvedValueOnce(ok(rows(26, 50), true, '5'))
    render(<Page />)
    expect(items()).toHaveLength(25)
    expect(screen.getByText('Showing 25 of 60')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(items()).toHaveLength(50))
    const [, groupId, search, request] = action.mock.calls[0]!
    expect([groupId, search]).toEqual([id(800), ''])
    expect(request).toEqual({
      after: {
        occurredOn: row(25).occurredOn,
        createdAt: row(25).createdAt,
        id: row(25).id,
      },
    })
    expect(screen.getByRole('button', { name: 'Row 26' })).toHaveFocus()
    await waitFor(() =>
      expect(live()).toHaveTextContent('25 more loaded. Showing 50 of 60.'),
    )
  })

  it('the last page hides the button; focus still goes to its first row', async () => {
    action.mockResolvedValueOnce(ok(rows(26, 30), false, '5'))
    render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(items()).toHaveLength(30))
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Row 26' })).toHaveFocus()
  })

  it('rows read at a newer revision are not shown beside older balances: the page is refreshed, then every row through the new last one is read there', async () => {
    const moved = [row(0), ...rows(1, 50)]
    action
      .mockResolvedValueOnce(ok(rows(26, 50), true, '6'))
      .mockResolvedValueOnce(ok(moved, true, '6'))
    const { rerender } = render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1))
    // Nothing is read or installed until the page is at revision 6.
    expect(action).toHaveBeenCalledTimes(1)
    expect(items()).toHaveLength(25)
    rerender(<Page revision="6" first={moved.slice(0, 25)} />)
    await waitFor(() => expect(items()).toHaveLength(51))
    expect(action.mock.calls[1]![3]).toEqual({
      through: {
        occurredOn: row(50).occurredOn,
        createdAt: row(50).createdAt,
        id: row(50).id,
      },
    })
    expect(items()[0]).toBe('Row 0')
    // 26 rows weren't there before: focus on the first of them.
    expect(screen.getByRole('button', { name: 'Row 0' })).toHaveFocus()
  })

  it('a re-read with fewer than a page left while more remain falls back to the first page (no dead end)', async () => {
    action.mockResolvedValueOnce(ok(rows(26, 50), true, '5'))
    const { rerender } = render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(items()).toHaveLength(50))
    // Everything shown moved past the cursor: the prefix comes back empty.
    action.mockResolvedValueOnce(ok([], true, '6'))
    const fresh = rows(51, 75)
    rerender(<Page revision="6" first={fresh} />)
    await waitFor(() =>
      expect(items()).toEqual(fresh.map((r) => r.description)),
    )
    action.mockResolvedValueOnce(ok(rows(76, 80), false, '6'))
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(items()).toHaveLength(30))
  })

  it('a Load more that adds nothing (the rest deleted meanwhile) focuses the Activity heading', async () => {
    action
      .mockResolvedValueOnce(ok([], false, '6'))
      .mockResolvedValueOnce(ok(rows(1, 25), false, '6'))
    const { rerender } = render(<Page />)
    screen.getByRole('button', { name: 'Load more' }).focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled())
    rerender(<Page revision="6" />)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull(),
    )
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        'Nothing more to load. Showing 25 of 60.',
      ),
    )
    expect(screen.getByRole('heading', { name: 'Activity' })).toHaveFocus()
  })

  it('a failed load says so, keeps the rows and the button, and can be tried again', async () => {
    action
      .mockResolvedValueOnce({ status: 'error' })
      .mockResolvedValueOnce(ok(rows(26, 50), true, '5'))
    render(<Page />)
    const button = screen.getByRole('button', { name: 'Load more' })
    await userEvent.click(button)
    await waitFor(() =>
      expect(live()).toHaveTextContent("Couldn't load more activity."),
    )
    expect(
      screen.getByText("Couldn't load more activity. Try again.", {
        selector: 'p:not([aria-live])',
      }),
    ).toBeInTheDocument()
    expect(items()).toHaveLength(25)
    expect(button).toHaveFocus()
    await userEvent.click(button)
    await waitFor(() => expect(items()).toHaveLength(50))
  })

  it('ignores clicks while a load is in flight', async () => {
    const pending = deferred<ActivityPageOutcome>()
    action.mockReturnValueOnce(pending.promise)
    render(<Page />)
    const button = screen.getByRole('button', { name: 'Load more' })
    await userEvent.click(button)
    expect(button).toHaveTextContent('Loading…')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(button)
    expect(action).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve(ok(rows(26, 50), true, '5')))
    expect(items()).toHaveLength(50)
  })

  it('a new page revision with more rows loaded reads them again, keeping the old ones until then', async () => {
    action.mockResolvedValueOnce(ok(rows(26, 50), true, '5'))
    const { rerender } = render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(items()).toHaveLength(50))

    const reread = deferred<ActivityPageOutcome>()
    action.mockReturnValueOnce(reread.promise)
    // The refresh after a write: Row 3 deleted.
    const without3 = rows(1, 26).filter((r) => r.id !== id(3))
    rerender(<Page revision="6" first={without3.slice(0, 25)} />)
    expect(action.mock.calls[1]![3]).toEqual({
      through: {
        occurredOn: row(50).occurredOn,
        createdAt: row(50).createdAt,
        id: row(50).id,
      },
    })
    // Still the rows at revision 5 (the overlay hides the delete).
    expect(items()).toHaveLength(50)
    await act(async () =>
      reread.resolve(
        ok(
          rows(1, 50).filter((r) => r.id !== id(3)),
          true,
          '6',
          activityTotals(rows(1, 59)),
        ),
      ),
    )
    expect(items()).toHaveLength(49)
    expect(screen.getByText('Showing 49 of 59')).toBeInTheDocument()
  })

  it('falls back to the first page when that read fails', async () => {
    action.mockResolvedValueOnce(ok(rows(26, 50), true, '5'))
    const { rerender } = render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(items()).toHaveLength(50))
    action.mockResolvedValueOnce({ status: 'error' })
    rerender(<Page revision="6" />)
    await waitFor(() => expect(items()).toHaveLength(25))
  })

  it('other filters start from their first page and drop an answer for the old ones', async () => {
    const late = deferred<ActivityPageOutcome>()
    action.mockReturnValueOnce(late.promise)
    const { rerender } = render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    const filtered = rows(60, 70)
    rerender(<Page search="?category=Other" first={filtered} />)
    await act(async () => late.resolve(ok(rows(26, 50), true, '5')))
    expect(items()).toEqual(filtered.map((r) => r.description))
    expect(screen.getByRole('button', { name: 'Load more' })).toHaveTextContent(
      'Load more',
    )
  })
})
