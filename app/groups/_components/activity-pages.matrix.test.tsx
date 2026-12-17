import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useMemo, useState } from 'react'
import type { ActivityPageOutcome } from '@/app/groups/[id]/activity-actions'
import {
  ACTIVITY_PAGE_SIZE,
  activityPage,
  activityTotals,
  ledgerSummary,
  type ActivityCursor,
} from '@/lib/dashboard/activity-page'
import { DEFAULT_FILTERS } from '@/lib/dashboard/filters'
import {
  newestFirst,
  type ActivityItem,
  type Balance,
  type ExpenseItem,
  type Group,
  type Member,
} from '@/lib/dashboard/rows'
import type { EntryContext } from '@/lib/expenses/types'
import type { Debt } from '@/lib/money/settle-types'
import { ExpenseEntryProvider } from './add-expense/entry-provider'
import {
  ActivityPagesProvider,
  LOAD_FAILED,
  REFRESH_WAIT_MS,
  PagedLedgerEdit,
  useActivityPages,
} from './activity-pages'
import { EditLockProvider } from './edit/edit-lock'
import { useLedgerEdit } from './edit/ledger-edit'
import { LiveActivityList } from './edit/live'

// #166 review: the list, the balances and the settle-up summary must
// always be from ONE ledger revision, whatever lands concurrently, and
// "Load more" must never dead-end. A fake server keeps every revision of
// a 60-expense ledger; the action and router.refresh read it as the real
// ones would. Table: what lands concurrently × what the user does.

const nav = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: nav.refresh }),
  usePathname: () => '/groups/g1',
  useSearchParams: () => new URLSearchParams(''),
}))
const deleteExpense = vi.hoisted(() => vi.fn())
vi.mock('@/app/groups/[id]/edit-actions', () => ({
  updateExpenseAction: vi.fn(),
  deleteExpenseAction: (...a: unknown[]) => deleteExpense(...a),
  deleteSettlementAction: vi.fn(),
}))
vi.mock('@/app/groups/[id]/expense-actions', () => ({
  saveExpenseAction: vi.fn(),
}))
const action = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<ActivityPageOutcome>>(),
)
vi.mock('@/app/groups/[id]/activity-actions', () => ({
  loadActivityAction: (...a: unknown[]) => action(...a),
}))

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ALEX = id(9001)
const BEN = id(9002)
const group: Group = {
  id: id(9900),
  name: 'Trip',
  description: null,
  currency: 'USD',
  createdAt: '2024-01-01T00:00:00Z',
}
const member = (mid: string, name: string, isYou: boolean): Member => ({
  id: mid,
  name,
  color: '#6366F1',
  sortOrder: isYou ? 0 : 1,
  removed: false,
  isYou,
  linked: isYou,
  accountDeleted: false,
  invitePending: false,
})
const members = [member(ALEX, 'Alex', true), member(BEN, 'Ben', false)]
const ctx: EntryContext = {
  userId: id(9800),
  groupId: group.id,
  currency: 'USD',
  meId: ALEX,
  today: '2024-12-31',
  members: members.map((m) => ({
    id: m.id,
    name: m.name,
    order: m.sortOrder,
    active: true,
  })),
  categories: [{ id: id(9100), name: 'Food & Drink' }],
}

/** Expense n: newest first by n (1 is the newest), $n paid by turns. */
function expense(n: number, patch: Partial<ExpenseItem> = {}): ExpenseItem {
  const each = BigInt(100 + n)
  const eid = id(n)
  return {
    kind: 'expense',
    id: eid,
    description: `Row ${n}`,
    payerId: n % 2 ? ALEX : BEN,
    occurredOn: '2024-03-10',
    createdAt: `2024-03-10T10:00:00.${String(1000 - n).padStart(6, '0')}Z`,
    amount: each * 2n,
    currency: 'USD',
    groupAmount: each * 2n,
    fxRate: '1',
    splitType: 'equal',
    recurring: null,
    notes: null,
    category: { name: 'Food & Drink', icon: 'utensils' },
    splits: [ALEX, BEN].map((memberId) => ({
      expenseId: eid,
      memberId,
      share: each,
      owed: each,
    })),
    version: 1,
    ...patch,
  }
}

function balancesOf(items: readonly ActivityItem[]): Map<string, Balance> {
  const out = new Map<string, Balance>(
    [ALEX, BEN].map((m) => [
      m,
      {
        memberId: m,
        paid: 0n,
        owed: 0n,
        settledOut: 0n,
        settledIn: 0n,
        net: 0n,
      },
    ]),
  )
  for (const item of items) {
    if (item.kind !== 'expense') continue
    out.get(item.payerId)!.paid += item.groupAmount
    for (const s of item.splits) out.get(s.memberId)!.owed += s.owed
  }
  for (const b of out.values()) b.net = b.paid - b.owed
  return out
}

/** The fake server: every revision of the ledger. */
const server = {
  history: new Map<number, ActivityItem[]>(),
  rev: 1,
  /** Runs once, as the next activity read starts (a concurrent write). */
  beforeRead: null as (() => void) | null,
}
const now = () => server.history.get(server.rev)!
function write(rows: ActivityItem[]) {
  server.rev++
  server.history.set(server.rev, [...rows].sort(newestFirst))
}

action.mockImplementation(async (...args: unknown[]) => {
  await Promise.resolve()
  const run = server.beforeRead
  server.beforeRead = null
  run?.()
  const request = args[3] as {
    after?: ActivityCursor
    through?: ActivityCursor
  }
  const rows = filtered(now(), args[2] as string)
  const page = activityPage(rows, request)
  return {
    status: 'ok',
    items: page.items,
    hasMore: page.hasMore,
    ledgerRevision: String(server.rev),
    totals: activityTotals(rows),
  }
})

/** The one filter the fake server knows: "payer=alex", Alex's expenses. */
const ALEX_PAID = 'payer=alex'
function filtered(rows: ActivityItem[], search: string): ActivityItem[] {
  return search === ALEX_PAID
    ? rows.filter((r) => r.kind === 'expense' && r.payerId === ALEX)
    : rows
}

/** What the page renders at a revision: cached, so props are stable. */
const snaps = new Map<string, ReturnType<typeof snapAt>>()
function snapAt(rev: number, search: string) {
  const rows = server.history.get(rev)!
  const shown = filtered(rows, search)
  const first = activityPage(shown, {})
  return {
    rev: String(rev),
    search,
    first: first.items,
    hasMore: first.hasMore,
    totals: activityTotals(shown),
    ledger: ledgerSummary(rows),
    balances: balancesOf(rows),
  }
}
const snap = (rev: number, search = '') => {
  const key = `${rev}|${search}`
  if (!snaps.has(key)) snaps.set(key, snapAt(rev, search))
  return snaps.get(key)!
}

/** What the page shows now, read by the assertions. */
const seen = {
  listRevision: '',
  pageRevision: '',
  status: '',
  items: [] as ActivityItem[],
  hasMore: false,
  balances: null as Map<string, Balance> | null,
  debts: [] as Debt[],
  count: 0,
  negative: false,
  api: null as ReturnType<typeof useLedgerEdit>,
}

function Probe({ pageRevision }: { pageRevision: string }) {
  const pages = useActivityPages()!
  const api = useLedgerEdit()!
  // After each commit: what the page shows now.
  useEffect(() => {
    seen.listRevision = pages.revision
    seen.pageRevision = pageRevision
    seen.status = pages.status
    seen.items = pages.items
    seen.hasMore = pages.hasMore
    seen.balances = api.balances
    seen.debts = api.debts
    seen.count = api.count
    seen.api = api
    if (api.debts.some((d) => d.amount < 0n)) seen.negative = true
  })
  return null
}

let showRevision: (rev: number) => void = () => {}
/** A navigation to other filters: the page re-renders at the server's revision. */
let navigate: (search: string) => void = () => {}
function Harness() {
  const [view, setView] = useState({ rev: server.rev, search: '' })
  useEffect(() => {
    showRevision = (rev) => setView((v) => ({ ...v, rev }))
    navigate = (search) => setView({ rev: server.rev, search })
  }, [])
  const s = useMemo(() => snap(view.rev, view.search), [view])
  return (
    <EditLockProvider>
      <ExpenseEntryProvider
        ctx={ctx}
        knownExpenseIds={[]}
        ledgerRevision={s.rev}
      >
        <ActivityPagesProvider
          userId={ctx.userId}
          groupId={group.id}
          search={s.search}
          first={s.first}
          hasMore={s.hasMore}
          totals={s.totals}
          ledgerRevision={s.rev}
        >
          <PagedLedgerEdit
            enabled
            ledger={s.ledger}
            balances={s.balances}
            ledgerRevision={s.rev}
          >
            <LiveActivityList
              locale="en-US"
              group={group}
              members={members}
              filters={DEFAULT_FILTERS}
            />
            <Probe pageRevision={s.rev} />
          </PagedLedgerEdit>
        </ActivityPagesProvider>
      </ExpenseEntryProvider>
    </EditLockProvider>
  )
}

/** router.refresh: the page re-renders at the server's revision. */
nav.refresh.mockImplementation(() => {
  setTimeout(() => act(() => showRevision(server.rev)), 0)
})

const loadMoreButton = () => screen.queryByRole('button', { name: 'Load more' })

async function quiet() {
  await waitFor(() => {
    expect(seen.status).toBe('idle')
    expect(seen.pageRevision).toBe(String(server.rev))
    expect(seen.listRevision).toBe(seen.pageRevision)
  })
}

/** Balances, summary and list all from the list's revision. */
function expectOneRevision() {
  const rows = server.history.get(Number(seen.listRevision))!
  expect(seen.listRevision).toBe(seen.pageRevision)
  expect(seen.balances).toEqual(balancesOf(rows))
  expect(seen.debts).toEqual(ledgerSummary(rows).debts)
  expect(seen.count).toBe(rows.length)
  // Every row shown is the server's at that revision, in its order.
  expect(seen.items).toEqual(rows.slice(0, seen.items.length))
  expect(seen.negative).toBe(false)
}

/** No dead end: while more remain, Load more adds rows. */
async function expectLoadMoreWorks() {
  if (!seen.hasMore) return
  const before = seen.items.length
  expect(before).toBeGreaterThanOrEqual(ACTIVITY_PAGE_SIZE)
  await userEvent.click(loadMoreButton()!)
  await quiet()
  expect(seen.items.length).toBeGreaterThan(before)
}

type Concurrent = 'none' | 'insert' | 'delete-loaded' | 'delete-rest' | 'move'

/** A write by someone else, relative to the rows shown now. */
function concurrent(kind: Concurrent) {
  if (kind === 'none') return
  const rows = now()
  const shown = new Set(seen.items.map((i) => i.id))
  if (kind === 'insert') {
    // Newest, $2,000 Ben paid for both: it moves the balances, and its
    // debt is more than Alex owed Ben before.
    const big = expense(500, {
      description: 'Inserted',
      createdAt: '2024-03-10T11:00:00Z',
      payerId: BEN,
      amount: 200000n,
      groupAmount: 200000n,
    })
    big.splits = big.splits.map((x) => ({
      ...x,
      share: 100000n,
      owed: 100000n,
    }))
    write([...rows, big])
  } else if (kind === 'delete-loaded') {
    write(rows.filter((r, i) => !shown.has(r.id) || i % 3))
  } else if (kind === 'delete-rest') {
    write(rows.filter((r) => shown.has(r.id)))
  } else {
    // Every row shown but the first moves past all the others.
    write(
      rows.map((r, i) =>
        shown.has(r.id) && i > 0 ? { ...r, occurredOn: '2024-01-01' } : r,
      ),
    )
  }
}

type Act = 'refresh' | 'load-more' | 'edit' | 'delete'

/** The row an edit or delete targets: the inserted one if shown. */
function target(): ExpenseItem {
  const rows = seen.items.filter((i): i is ExpenseItem => i.kind === 'expense')
  return rows.find((r) => r.description === 'Inserted') ?? rows.at(-1)!
}

async function userAct(kind: Act, what: Concurrent) {
  if (kind === 'refresh') {
    concurrent(what)
    nav.refresh()
    return
  }
  // The others start with a Load more whose read sees the concurrent write.
  server.beforeRead = () => concurrent(what)
  await userEvent.click(loadMoreButton()!)
  if (kind === 'load-more') return
  // Straight away, before anything settles: the user changes a row.
  await waitFor(() => expect(seen.items.length).toBeGreaterThan(0))
  const row = target()
  if (kind === 'edit') {
    const next: ExpenseItem = {
      ...row,
      amount: row.amount + 1000n,
      groupAmount: row.groupAmount + 1000n,
      splits: row.splits.map((s) => ({
        ...s,
        share: s.share + 500n,
        owed: s.owed + 500n,
      })),
    }
    act(() => seen.api!.applyEdit('edit-1', row.id, next))
    await act(async () => {
      if (now().some((r) => r.id === row.id)) {
        write(now().map((r) => (r.id === row.id ? next : r)))
        seen.api!.settle('edit-1', String(server.rev), 2)
      } else {
        seen.api!.settle('edit-1', null)
      }
      nav.refresh()
    })
    return
  }
  deleteExpense.mockImplementationOnce(async () => {
    if (!now().some((r) => r.id === row.id)) return { status: 'gone' }
    write(now().filter((r) => r.id !== row.id))
    nav.refresh()
    return {
      status: 'deleted',
      result: {
        expense_id: row.id,
        replayed: false,
        ledger_revision: String(server.rev),
      },
    }
  })
  act(() => seen.api!.askDelete({ kind: 'expense', item: row, invoker: null }))
  await userEvent.click(screen.getByRole('button', { name: 'Delete expense' }))
}

const CONCURRENT: Concurrent[] = [
  'none',
  'insert',
  'delete-loaded',
  'delete-rest',
  'move',
]
const ACTS: Act[] = ['refresh', 'load-more', 'edit', 'delete']

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  snaps.clear()
  server.history.clear()
  server.rev = 1
  server.beforeRead = null
  server.history.set(
    1,
    Array.from({ length: 60 }, (_, i) => expense(i + 1)).sort(newestFirst),
  )
  seen.negative = false
})

describe.each(ACTS)('%s', (actKind) => {
  it.each(CONCURRENT)(
    'with a concurrent %s: one revision everywhere, focus kept, no dead end',
    async (what) => {
      render(<Harness />)
      if (actKind === 'refresh') {
        // A refresh matters with more than the first page shown.
        await userEvent.click(loadMoreButton()!)
        await quiet()
        expect(seen.items).toHaveLength(50)
      }
      const shownBefore = new Set(seen.items.map((i) => i.id))
      await userAct(actKind, what)
      await quiet()
      expectOneRevision()
      if (actKind === 'load-more') {
        // Focus: the first row added, else the button, else the heading.
        const added = seen.items.find((i) => !shownBefore.has(i.id))
        const focus = document.activeElement
        if (added) {
          expect(focus?.closest('[data-row]')?.getAttribute('data-row')).toBe(
            `expense:${added.id}`,
          )
        } else {
          expect(focus).toBe(
            loadMoreButton() ??
              screen.getByRole('heading', { name: 'Activity' }),
          )
        }
      }
      await expectLoadMoreWorks()
      expectOneRevision()
    },
  )
})

describe('the wait for a refresh and the filters (#174 round 2)', () => {
  afterEach(() => {
    vi.useRealTimers()
    nav.refresh.mockImplementation(() => {
      setTimeout(() => act(() => showRevision(server.rev)), 0)
    })
  })

  it('a refresh that never reaches the newer revision ends in the failure state, announced, and Load more works again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<Harness />)
    // The refresh comes back at the same revision: the page stays at 1.
    nav.refresh.mockImplementation(() => {})
    server.beforeRead = () => concurrent('insert')
    await user.click(loadMoreButton()!)
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled())
    expect(seen.status).toBe('loading')
    act(() => vi.advanceTimersByTime(REFRESH_WAIT_MS))
    await waitFor(() => expect(seen.status).toBe('error'))
    await waitFor(() =>
      expect(
        screen.getByText(LOAD_FAILED, { selector: '[aria-live]' }),
      ).toBeInTheDocument(),
    )
    const button = loadMoreButton()!
    expect(button).not.toHaveAttribute('aria-disabled')
    // Still one revision: the rows shown are the page's.
    expect(seen.listRevision).toBe('1')
    expect(seen.pageRevision).toBe('1')
    expect(seen.items).toHaveLength(ACTIVITY_PAGE_SIZE)
    // Refreshes work again: Try again gets there.
    nav.refresh.mockImplementation(() => {
      setTimeout(() => act(() => showRevision(server.rev)), 0)
    })
    await user.click(button)
    await quiet()
    expectOneRevision()
    expect(seen.items.length).toBeGreaterThan(ACTIVITY_PAGE_SIZE)
  })

  it('a filter change while the rows shown are being read again drops that read: the new filter shows its own first page', async () => {
    render(<Harness />)
    await userEvent.click(loadMoreButton()!)
    await quiet()
    expect(seen.items).toHaveLength(50)
    // A write lands; the refresh that shows it is still on its way…
    nav.refresh.mockImplementationOnce(() => {})
    server.beforeRead = () => concurrent('insert')
    await userEvent.click(loadMoreButton()!)
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled())
    const calls = action.mock.calls.length
    const focus = document.activeElement
    // …when the user picks another filter (the page at the new revision).
    act(() => navigate(ALEX_PAID))
    await waitFor(() => expect(seen.pageRevision).toBe(String(server.rev)))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    const first = snap(server.rev, ALEX_PAID).first
    expect(seen.items).toEqual(first)
    expect(seen.status).toBe('idle')
    // No read for the old rows under the new filter, and focus stays put.
    expect(
      action.mock.calls
        .slice(calls)
        .filter((c) => (c[3] as { through?: unknown }).through),
    ).toEqual([])
    expect(document.activeElement).toBe(focus)
  })
})
