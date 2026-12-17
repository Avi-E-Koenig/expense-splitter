import { act, render, screen, waitFor, within } from '@testing-library/react'
import { ledgerSummary } from '@/lib/dashboard/activity-page'
import userEvent from '@testing-library/user-event'
import type {
  ActivityItem,
  Balance,
  ExpenseItem,
  Group,
  Member,
  SettlementItem,
} from '@/lib/dashboard/rows'
import type { EntryContext, RebaseStep } from '@/lib/expenses/types'
import { onLedgerChange } from '@/lib/guest/nudge'
import { DEFAULT_FILTERS, type DashboardFilters } from '@/lib/dashboard/filters'
import { ExpenseEntryProvider } from '../add-expense/entry-provider'
import { AddExpenseButton, ExpenseSheet } from '../add-expense/expense-sheet'
import { EditSheet } from './edit-sheet'
import {
  mockSideColumn,
  reachableOutside,
  silencedLiveRegions,
} from '@/test/side-column'
import { LedgerEditProvider } from './ledger-edit'
import { LiveActivityList, LiveBalances } from './live'
import { EditLockProvider } from './edit-lock'
import { RecordPaymentButton } from '../settle/settle-sheet'
import { GroupSettleEntry } from '../settle/group-settle'
import { useSettle } from '../settle/settle-provider'
import type { SettleContext } from '@/lib/settlements/types'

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
const actions = vi.hoisted(() => ({
  update: vi.fn(),
  deleteExpense: vi.fn(),
  deleteSettlement: vi.fn(),
}))
vi.mock('@/app/groups/[id]/edit-actions', () => ({
  updateExpenseAction: (...a: unknown[]) => actions.update(...a),
  deleteExpenseAction: (...a: unknown[]) => actions.deleteExpense(...a),
  deleteSettlementAction: (...a: unknown[]) => actions.deleteSettlement(...a),
}))
vi.mock('@/app/groups/[id]/expense-actions', () => ({
  saveExpenseAction: vi.fn(),
}))
const fx = vi.hoisted(() => vi.fn())
vi.mock('@/app/groups/[id]/fx-actions', () => ({
  readFxPairAction: (from: string, to: string) => fx(from, to),
}))

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  nav.search = ''
  vi.clearAllMocks()
  // No market rate unless a test gives one (#165).
  fx.mockResolvedValue({ status: 'ok', pair: null })
  localStorage.clear()
})

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ALEX = id(1)
const BEN = id(2)
const FOOD = id(100)
const GEAR = id(101)

const group: Group = {
  id: id(900),
  name: 'Trip',
  description: null,
  currency: 'USD',
  createdAt: '2024-03-01T00:00:00Z',
}
const members: Member[] = [
  {
    id: ALEX,
    name: 'Alex',
    color: '#6366F1',
    sortOrder: 0,
    removed: false,
    isYou: true,
    linked: true,
    accountDeleted: false,
    invitePending: false,
  },
  {
    id: BEN,
    name: 'Ben',
    color: '#F59E0B',
    sortOrder: 1,
    removed: false,
    isYou: false,
    linked: false,
    accountDeleted: false,
    invitePending: false,
  },
]
const ctx: EntryContext = {
  userId: id(800),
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
  categories: [
    { id: FOOD, name: 'Food & Drink' },
    { id: GEAR, name: 'Gear' },
  ],
}

function expense(
  n: number,
  description: string,
  payerId: string,
  each: bigint,
  patch: Partial<ExpenseItem> = {},
): ExpenseItem {
  const eid = id(n)
  return {
    kind: 'expense',
    id: eid,
    description,
    payerId,
    occurredOn: '2024-03-10',
    createdAt: `2024-03-10T10:0${n % 10}:00Z`,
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
    version: 2,
    ...patch,
  }
}

const dinner = expense(10, 'Dinner', ALEX, 1500n)
const taxi = expense(11, 'Taxi', BEN, 500n)
const payback: SettlementItem = {
  kind: 'settlement',
  id: id(20),
  from: BEN,
  to: ALEX,
  occurredOn: '2024-03-12',
  createdAt: '2024-03-12T10:00:00Z',
  amount: 500n,
  currency: 'USD',
  groupAmount: 500n,
  note: null,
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

function Page({
  activity,
  ledgerActivity = activity,
  listRevision,
  pinned,
  revision = '5',
  enabled = true,
  filters = DEFAULT_FILTERS,
  splitTypes,
  settle = false,
  entryButtons = false,
  addSheet = false,
  currency = 'USD',
  epoch = 0,
  rebases = [],
}: {
  /** The rows the list has loaded. */
  activity: ActivityItem[]
  /** The whole ledger (balances, summary); the loaded rows by default. */
  ledgerActivity?: ActivityItem[]
  /** The loaded rows' revision when it lags the page's (#166). */
  listRevision?: string
  /** An ?edit= target past the loaded rows (#166). */
  pinned?: ExpenseItem
  revision?: string
  enabled?: boolean
  filters?: DashboardFilters
  /** capabilities.split_types; absent: equal only. */
  splitTypes?: EntryContext['splitTypes']
  /** With the settle form and the suggestions, as on the page. */
  settle?: boolean
  /** The page's own Add expense and Record a payment buttons. */
  entryButtons?: boolean
  /** With the Add expense sheet, as on the page. */
  addSheet?: boolean
  /** The group’s currency now, its epoch and rebases (#20, #165). */
  currency?: EntryContext['currency']
  epoch?: number
  rebases?: RebaseStep[]
}) {
  const shown = { ...group, currency }
  const balances = balancesOf(ledgerActivity)
  const settleCtx: SettleContext = {
    userId: ctx.userId,
    groupId: ctx.groupId,
    currency,
    meId: ALEX,
    today: ctx.today,
    members: members.map((m) => ({
      id: m.id,
      name: m.name,
      order: m.sortOrder,
      removed: false,
      net: balances.get(m.id)!.net,
    })),
  }
  const content = (
    <>
      <EditSheet />
      {addSheet && <ExpenseSheet />}
      <LiveBalances
        locale="en-US"
        group={shown}
        members={members}
        balances={balances}
        suggestions={settle ? ledgerSummary(ledgerActivity) : null}
        smallBalanceMinor={100n}
      />
      {settle && <SettleNets />}
      {entryButtons && <AddExpenseButton id="main-add" />}
      {entryButtons && <RecordPaymentButton />}
      <AddExpenseButton id="sticky-add" inertWhileOpen />
      <LiveActivityList
        locale="en-US"
        group={shown}
        members={members}
        activity={activity}
        filters={filters}
      />
    </>
  )
  return (
    <EditLockProvider>
      <ExpenseEntryProvider
        ctx={{
          ...ctx,
          ...(splitTypes && { splitTypes }),
          currency,
          currencyEpoch: epoch,
          rebases,
        }}
        knownExpenseIds={[]}
        ledgerRevision={revision}
      >
        <LedgerEditProvider
          enabled={enabled}
          activity={activity}
          ledger={ledgerSummary(ledgerActivity)}
          pinned={pinned}
          balances={balances}
          ledgerRevision={revision}
          listRevision={listRevision}
        >
          {settle ? (
            <GroupSettleEntry
              ctx={settleCtx}
              knownSettlementIds={[]}
              ledgerRevision={revision}
            >
              {content}
            </GroupSettleEntry>
          ) : (
            content
          )}
        </LedgerEditProvider>
      </ExpenseEntryProvider>
    </EditLockProvider>
  )
}

/** The nets the settle form caps payments with, as text. */
function SettleNets() {
  const s = useSettle()
  return (
    <p data-testid="settle-nets">
      {s.ctx.members.map((m) => `${m.name} ${m.net}`).join('; ')}
    </p>
  )
}

const snapshot: ActivityItem[] = [payback, taxi, dinner]
const yourBalance = () => screen.getByRole('region', { name: 'Your balance' })
const activityList = () => screen.getByRole('region', { name: 'Activity' })

async function openRow(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(within(activityList()).getByText(name))
}

describe('deleting an expense', () => {
  it('confirms by name and amount, removes the row and updates the balances at once', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.deleteExpense.mockReturnValue(new Promise((r) => (resolve = r)))
    const changes = vi.fn()
    const stop = onLedgerChange(ctx.userId, changes)
    render(<Page activity={snapshot} />)
    // Alex: paid 30, owes 20, received 5 → +5.
    expect(yourBalance()).toHaveTextContent('$5.00')

    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this expense?' })
    expect(dialog).toHaveTextContent(
      'Dinner, $30.00, and its split will be removed.',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Delete expense' }),
    )

    // Optimistic: gone from the list, and the balance already without it.
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
    expect(yourBalance()).toHaveTextContent('$10.00')
    expect(screen.getByRole('heading', { name: 'Activity' })).toHaveFocus()
    expect(actions.deleteExpense).toHaveBeenCalledWith(ctx.userId, {
      p_group_id: group.id,
      p_expense_id: dinner.id,
      p_expected_version: 2,
      p_request_id: expect.any(String),
    })
    await act(async () =>
      resolve({
        status: 'deleted',
        result: {
          expense_id: dinner.id,
          replayed: false,
          ledger_revision: '6',
        },
      }),
    )
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
    // A confirmed change, for a guest's save nudge (#18 part C).
    expect(changes).toHaveBeenCalledTimes(1)
    stop()
  })

  it('moves focus to the next row', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockReturnValue(new Promise(() => {}))
    // Newest first: Taxi (10:01), then Dinner (10:00).
    render(<Page activity={[taxi, dinner]} />)
    await openRow(user, 'Taxi')
    await user.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    expect(document.getElementById(`row-expense-${dinner.id}`)).toHaveFocus()
  })

  it('rolls back the row AND the balances when refused', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockResolvedValue({
      status: 'rejected',
      code: 'NOT_A_MEMBER',
      message: "You're no longer a member of this group.",
    })
    const changes = vi.fn()
    const stop = onLedgerChange(ctx.userId, changes)
    render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    await waitFor(() =>
      expect(within(activityList()).getByText('Dinner')).toBeVisible(),
    )
    // A refusal is no change (#18 part C).
    expect(changes).not.toHaveBeenCalled()
    stop()
    expect(yourBalance()).toHaveTextContent('$5.00')
    expect(
      screen.getByRole('group', { name: 'Change not made' }),
    ).toHaveTextContent(
      "Couldn't delete Dinner, $30.00: You're no longer a member of this group.",
    )
  })

  it('refuses on a conflict, restores the row and refreshes', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockResolvedValue({
      status: 'conflict',
      currentVersion: 3,
    })
    render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled())
    expect(within(activityList()).getByText('Dinner')).toBeVisible()
    expect(
      screen.getByRole('group', { name: 'Change not made' }),
    ).toHaveTextContent(/changed by someone else/)
  })

  it('Cancel deletes nothing and returns focus to the Delete button', async () => {
    const user = userEvent.setup()
    render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    const del = screen.getByRole('button', { name: 'Delete Dinner' })
    await user.click(del)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(actions.deleteExpense).not.toHaveBeenCalled()
    expect(del).toHaveFocus()
  })

  it('warns when a settlement was recorded after the expense', async () => {
    const user = userEvent.setup()
    render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'A settlement was recorded after this expense. Balances will recompute',
    )
  })
})

describe('deleting a settlement', () => {
  it('names the payment and removes it, with the balances', async () => {
    const user = userEvent.setup()
    actions.deleteSettlement.mockResolvedValue({
      status: 'deleted',
      result: {
        settlement_id: payback.id,
        replayed: false,
        ledger_revision: '6',
      },
    })
    const changes = vi.fn()
    const stop = onLedgerChange(ctx.userId, changes)
    render(<Page activity={snapshot} />)
    await user.click(
      screen.getByRole('button', {
        name: 'Delete settlement: Ben paid Alex (you)',
      }),
    )
    expect(
      screen.getByRole('dialog', { name: 'Delete this settlement?' }),
    ).toHaveTextContent('The payment of $5.00 will be removed')
    await user.click(screen.getByRole('button', { name: 'Delete settlement' }))
    expect(within(activityList()).queryByText('Settlement')).toBeNull()
    // Without Ben's $5: Alex is owed $10.
    expect(yourBalance()).toHaveTextContent('$10.00')
    expect(actions.deleteSettlement).toHaveBeenCalledWith(ctx.userId, {
      p_group_id: group.id,
      p_settlement_id: payback.id,
      p_request_id: expect.any(String),
    })
    await waitFor(() => expect(changes).toHaveBeenCalledTimes(1))
    stop()
  })
})

describe('editing an expense', () => {
  it('a close that lands with Add opening leaves focus in the Add sheet (#147)', async () => {
    const user = userEvent.setup()
    const page = () => <Page activity={snapshot} addSheet />
    const { rerender } = render(page())
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Edit Dinner' }))
    nav.search = `edit=${dinner.id}`
    rerender(page())
    await user.click(
      screen.getByRole('button', { name: 'Close the edit expense form' }),
    )
    expect(nav.replace).toHaveBeenCalled()
    // The close and the Add expense click land in one commit.
    nav.search = 'add=expense'
    rerender(page())
    const sheet = screen.getByRole('dialog', { name: 'Add an expense' })
    expect(sheet.contains(document.activeElement)).toBe(true)
  })

  it('with no other sheet open, closing the editor returns focus to Edit', async () => {
    const user = userEvent.setup()
    const page = () => <Page activity={snapshot} addSheet />
    const { rerender } = render(page())
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Edit Dinner' }))
    nav.search = `edit=${dinner.id}`
    rerender(page())
    await user.click(
      screen.getByRole('button', { name: 'Close the edit expense form' }),
    )
    nav.search = ''
    rerender(page())
    expect(screen.getByRole('button', { name: 'Edit Dinner' })).toHaveFocus()
  })

  it('is offered for an expense in another currency too (#165)', async () => {
    const user = userEvent.setup()
    const yen = expense(12, 'Ramen', ALEX, 500n, {
      currency: 'JPY',
      amount: 1500n,
    })
    render(<Page activity={[dinner, yen]} />)
    await openRow(user, 'Ramen')
    await user.click(screen.getByRole('button', { name: 'Edit Ramen' }))
    expect(nav.push).toHaveBeenCalledWith(`/groups/g1?edit=${yen.id}`, {
      scroll: false,
    })
  })

  const ALL = ['equal', 'exact', 'percentage', 'shares'] as const
  const exactCab = expense(13, 'Cab', ALEX, 0n, {
    splitType: 'exact',
    amount: 1000n,
    groupAmount: 1000n,
    splits: [
      {
        expenseId: id(13),
        memberId: ALEX,
        share: 700n,
        owed: 700n,
        inputValue: '7.00',
      },
      {
        expenseId: id(13),
        memberId: BEN,
        share: 300n,
        owed: 300n,
        inputValue: '3.00',
      },
    ],
  })

  it.each([
    ['exact', '7.00', '3.00'],
    ['percentage', '70', '30'],
    ['shares', '7', '3'],
  ] as const)(
    'a %s split: Edit is disabled, with the reason, until capabilities list it; Delete always works',
    async (splitType, x, y) => {
      const user = userEvent.setup()
      const item: ExpenseItem = {
        ...exactCab,
        splitType,
        splits: [
          { ...exactCab.splits[0]!, inputValue: x },
          { ...exactCab.splits[1]!, inputValue: y },
        ],
      }
      const { unmount } = render(<Page activity={[item]} />)
      await openRow(user, 'Cab')
      const edit = screen.getByRole('button', { name: 'Edit Cab' })
      expect(edit).toBeDisabled()
      expect(edit).toHaveAccessibleDescription(
        'Only equal splits can be edited for now.',
      )
      expect(
        screen.getByText('Only equal splits can be edited for now.'),
      ).toBeVisible()
      expect(screen.getByRole('button', { name: 'Delete Cab' })).toBeEnabled()
      // An ?edit= link to it doesn't open the form either.
      unmount()
      nav.search = `edit=${item.id}`
      const again = render(<Page activity={[item]} />)
      expect(
        screen.getByText("This expense can't be edited here yet."),
      ).toBeVisible()
      again.unmount()

      nav.search = ''
      render(<Page activity={[item]} splitTypes={ALL} />)
      await openRow(user, 'Cab')
      expect(screen.getByRole('button', { name: 'Edit Cab' })).toBeEnabled()
      expect(
        screen.queryByText('Only equal splits can be edited for now.'),
      ).toBeNull()
    },
  )

  it('edits an exact split with its stored amounts, sending the type and values', async () => {
    const user = userEvent.setup()
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${exactCab.id}`
    render(<Page activity={[exactCab]} splitTypes={ALL} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    expect(within(sheet).getByLabelText('Amount', { exact: true })).toHaveValue(
      '10.00',
    )
    await user.click(
      within(sheet).getByRole('button', { name: /Split by exact amounts/ }),
    )
    const alex = within(sheet).getByLabelText(/Alex/, {
      selector: 'input[type="text"], input:not([type])',
    })
    expect(alex).toHaveValue('7.00')
    await user.clear(alex)
    await user.type(alex, '6')
    const ben = within(sheet).getByLabelText(/Ben/, {
      selector: 'input[type="text"], input:not([type])',
    })
    await user.clear(ben)
    await user.type(ben, '4')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    expect(actions.update).toHaveBeenCalledWith(
      ctx.userId,
      expect.objectContaining({
        p_amount_minor: '1000',
        p_split_type: 'exact',
        p_split_values: ['600', '400'],
        p_expense_id: exactCab.id,
      }),
    )
    // The optimistic row has the new shares: Alex owes 6, paid 10 → +4.
    expect(yourBalance()).toHaveTextContent('$4.00')
  })

  it('SPLIT_TYPE_NOT_EDITABLE is final: says so (focused), rolls back, forgets the request', async () => {
    const user = userEvent.setup()
    // First no answer (unknown), then the retry's final refusal.
    actions.update.mockResolvedValueOnce({ status: 'unknown' })
    actions.update.mockResolvedValueOnce({
      status: 'rejected',
      code: 'SPLIT_TYPE_NOT_EDITABLE',
      message: "This expense's split can't be edited yet.",
    })
    nav.search = `edit=${exactCab.id}`
    render(<Page activity={[exactCab]} splitTypes={ALL} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    const unconfirmed = await within(sheet).findByText(
      /couldn't confirm the save/,
    )
    expect(unconfirmed).toHaveFocus()
    // A real retry: the same request (same id) again.
    await user.click(within(sheet).getByRole('button', { name: 'Try again' }))
    expect(actions.update).toHaveBeenCalledTimes(2)
    expect(actions.update.mock.calls[1]![1]).toEqual(
      actions.update.mock.calls[0]![1],
    )
    const refusal = await within(sheet).findByText(
      "This expense's split can't be edited yet.",
    )
    expect(refusal).toHaveFocus()
    expect(yourBalance()).toHaveTextContent('$3.00')
    expect(
      Object.keys(localStorage).filter((k) => k.includes('edit-expense')),
    ).toEqual([])
    // Not retried: the next save is a new request (a new id).
    expect(
      within(sheet).queryByRole('button', { name: 'Try again' }),
    ).toBeNull()
  })

  it('a pending edit blocks editing or deleting that expense again, and reopening it', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${dinner.id}`
    const { rerender } = render(<Page activity={snapshot} />)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    // Closed while the save is in flight (Escape, Close).
    nav.search = ''
    rerender(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    const busy = 'Saving changes to this expense…'
    for (const name of ['Edit Dinner', 'Delete Dinner']) {
      const button = screen.getByRole('button', { name })
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription(busy)
    }
    // Back to ?edit=: the editor waits instead of starting from old values.
    nav.search = `edit=${dinner.id}`
    rerender(<Page activity={snapshot} />)
    const sheet = screen.getByRole('region', { name: 'Edit expense' })
    expect(sheet).toHaveTextContent(busy)
    expect(within(sheet).queryByLabelText('Amount')).toBeNull()
    // Refused: rolled back, and the editor opens.
    await act(async () =>
      resolve({ status: 'rejected', code: 'NOT_A_MEMBER', message: 'x' }),
    )
    expect(
      within(
        screen.getByRole('dialog', { name: 'Edit expense' }),
      ).getByLabelText('Amount'),
    ).toHaveValue('30.00')
    // Open in the editor now: its row can't delete it meanwhile.
    const del = screen.getByRole('button', { name: 'Delete Dinner' })
    expect(del).toBeDisabled()
    expect(del).toHaveAccessibleDescription(
      'Close the editor to delete this expense.',
    )
    // The reopened editor's own save keeps it mounted (it no longer waits),
    // and its refusal keeps the draft and focuses the field.
    actions.update.mockResolvedValue({
      status: 'rejected',
      code: 'DESCRIPTION_INVALID',
      field: 'description',
      message: 'Add a description.',
    })
    const reopened = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.clear(within(reopened).getByLabelText('Amount'))
    await user.type(within(reopened).getByLabelText('Amount'), '45')
    await user.click(
      within(reopened).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() =>
      expect(within(reopened).getByLabelText('Description')).toHaveFocus(),
    )
    expect(reopened).toBeInTheDocument()
    expect(reopened).toHaveTextContent('Add a description.')
    expect(reopened).not.toHaveTextContent(busy)
    expect(within(reopened).getByLabelText('Amount')).toHaveValue('45')
    expect(actions.update).toHaveBeenCalledTimes(2)
  })

  it('a held save blocks every sheet that would replace the editor', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} settle entryButtons />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    const wait = 'Wait until the open edit has saved.'
    // Add expense, Record a payment: nothing opens, and it says why.
    await user.click(document.getElementById('main-add')!)
    await user.click(document.getElementById('record-payment-button')!)
    expect(nav.push).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(
        document.querySelector(
          'p.sr-only[aria-live="polite"][aria-atomic="true"]',
        ),
      ).toHaveTextContent(wait),
    )
    // Another expense's Edit: disabled, with the reason.
    await openRow(user, 'Taxi')
    const editTaxi = screen.getByRole('button', { name: 'Edit Taxi' })
    expect(editTaxi).toBeDisabled()
    expect(editTaxi).toHaveAccessibleDescription(wait)
    expect(nav.push).not.toHaveBeenCalled()
    // The refusal lands on the still-open editor.
    await act(async () =>
      resolve({
        status: 'rejected',
        code: 'DESCRIPTION_INVALID',
        field: 'description',
        message: 'Add a description.',
      }),
    )
    expect(within(sheet).getByLabelText('Description')).toHaveFocus()
    // Answered: the sheets open again.
    expect(screen.getByRole('button', { name: 'Edit Taxi' })).toBeEnabled()
    await user.click(document.getElementById('main-add')!)
    expect(nav.push).toHaveBeenCalledTimes(1)
  })

  it('while a save is in flight the editor stays: Close disabled, Escape ignored, no second send', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    const close = within(sheet).getByRole('button', {
      name: 'Close the edit expense form',
    })
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    expect(close).toBeDisabled()
    await user.keyboard('{Escape}')
    await user.click(within(sheet).getByRole('button', { name: /Sav/ }))
    expect(nav.replace).not.toHaveBeenCalled()
    expect(actions.update).toHaveBeenCalledTimes(1)
    // The refusal lands on the open editor, focused on its field.
    await act(async () =>
      resolve({
        status: 'rejected',
        code: 'DESCRIPTION_INVALID',
        field: 'description',
        message: 'Add a description.',
      }),
    )
    expect(within(sheet).getByLabelText('Description')).toHaveFocus()
    expect(close).toBeEnabled()
    await user.click(close)
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
  })

  it('a held delete: the editor opened meanwhile waits, and the row comes back on refusal', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.deleteExpense.mockReturnValue(new Promise((r) => (resolve = r)))
    const { rerender } = render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
    // A stale ?edit= link to it while the delete is in flight.
    nav.search = `edit=${dinner.id}`
    rerender(<Page activity={snapshot} />)
    const sheet = screen.getByRole('region', { name: 'Edit expense' })
    expect(sheet).toHaveTextContent('Saving changes to this expense…')
    expect(
      within(sheet).queryByRole('button', { name: 'Save changes' }),
    ).toBeNull()
    expect(actions.update).not.toHaveBeenCalled()
    await act(async () =>
      resolve({ status: 'rejected', code: 'NOT_A_MEMBER', message: 'x' }),
    )
    expect(within(activityList()).getByText('Dinner')).toBeVisible()
    expect(actions.update).not.toHaveBeenCalled()
  })

  it('the expense open in the editor cannot be deleted from its row', async () => {
    const user = userEvent.setup()
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    const del = screen.getByRole('button', { name: 'Delete Dinner' })
    expect(del).toBeDisabled()
    expect(del).toHaveAccessibleDescription(
      'Close the editor to delete this expense.',
    )
    // Another expense still can be.
    await openRow(user, 'Taxi')
    expect(screen.getByRole('button', { name: 'Delete Taxi' })).toBeEnabled()
  })

  it('an edit held in flight keeps its split type and inputs, and rolls them back', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${exactCab.id}`
    render(<Page activity={[exactCab]} splitTypes={ALL} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.click(
      within(sheet).getByRole('button', { name: /Split by exact amounts/ }),
    )
    const alex = within(sheet).getByLabelText(/Alex/, {
      selector: 'input[type="text"], input:not([type])',
    })
    await user.clear(alex)
    await user.type(alex, '6')
    const ben = within(sheet).getByLabelText(/Ben/, {
      selector: 'input[type="text"], input:not([type])',
    })
    await user.clear(ben)
    await user.type(ben, '4')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    // The optimistic row still says Exact (not equal) at 6 / 4.
    const row = within(activityList()).getByText('Cab').closest('li')!
    expect(within(row).getByText('Exact')).toBeVisible()
    expect(row).toHaveTextContent('$6.00')
    expect(row).toHaveTextContent('$4.00')
    await act(async () =>
      resolve({ status: 'rejected', code: 'NOT_A_MEMBER', message: 'x' }),
    )
    const back = within(activityList()).getByText('Cab').closest('li')!
    expect(within(back).getByText('Exact')).toBeVisible()
    expect(back).toHaveTextContent('$7.00')
    expect(back).toHaveTextContent('$3.00')
  })

  it.each([
    {
      type: 'exact',
      button: 'Exact amounts',
      alex: '010',
      ben: '',
      want: ['10.00', '0.00'],
    },
    {
      type: 'percentage',
      button: 'Percentages',
      alex: '100',
      ben: '',
      want: ['100', '0'],
    },
    {
      type: 'shares',
      button: 'Shares',
      alex: '02',
      ben: '',
      want: ['2', '0'],
    },
  ])(
    'a saved $type edit with a blank zero and a leading zero reopens with its values and version before the snapshot catches up',
    async ({ button, alex, ben, want }) => {
      const user = userEvent.setup()
      // The full answer (#165): the row is rebuilt from it, not the preview.
      actions.update.mockImplementation(
        async (_user: string, args: { p_participant_ids: string[] }) => ({
          status: 'saved',
          result: {
            expense_id: exactCab.id,
            replayed: false,
            ledger_revision: '6',
            currency: 'USD',
            amount_minor: '1000',
            group_amount_minor: '1000',
            fx_rate: '1',
            fx_source: 'market',
            fx_provider_ts: null,
            fx_stale_at_save: false,
            fx_quote_ccy: 'USD',
            fx_epoch: 0,
            effective_group_amount_minor: '1000',
            version: 3,
            shares: args.p_participant_ids.map((member_id) => ({
              member_id,
              share_minor: '500',
              owed_minor: '500',
            })),
          },
        }),
      )
      nav.search = `edit=${exactCab.id}`
      const { rerender } = render(
        <Page activity={[exactCab]} splitTypes={ALL} />,
      )
      const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
      await user.click(within(sheet).getByRole('button', { name: /^Split by/ }))
      await user.click(within(sheet).getByRole('radio', { name: button }))
      const field = (name: RegExp) =>
        within(
          screen.getByRole('dialog', { name: 'Edit expense' }),
        ).getByLabelText(name, {
          selector: 'input[type="text"], input:not([type])',
        })
      await user.clear(field(/Alex/))
      if (alex) await user.type(field(/Alex/), alex)
      await user.clear(field(/Ben/))
      if (ben) await user.type(field(/Ben/), ben)
      await user.click(
        within(sheet).getByRole('button', { name: 'Save changes' }),
      )
      await waitFor(() => expect(nav.replace).toHaveBeenCalled())
      expect(actions.update).toHaveBeenCalledTimes(1)
      // Saved (revision 6) but the snapshot is still at 5: the optimistic
      // row holds the inputs as the snapshot will, so it stays editable
      // (an unreadable input would gate it as "only equal splits").
      nav.search = ''
      rerender(<Page activity={[exactCab]} splitTypes={ALL} />)
      await openRow(user, 'Cab')
      const edit = screen.getByRole('button', { name: 'Edit Cab' })
      expect(edit).toBeEnabled()
      expect(edit).not.toHaveAccessibleDescription()
      await user.click(edit)
      expect(nav.push).toHaveBeenCalledWith(`/groups/g1?edit=${exactCab.id}`, {
        scroll: false,
      })
      // Reopened before the snapshot catches up: the form holds the saved
      // values, and its next save is sent against the version the RPC
      // returned (3), not the snapshot's (2).
      nav.search = `edit=${exactCab.id}`
      rerender(<Page activity={[exactCab]} splitTypes={ALL} />)
      const again = screen.getByRole('dialog', { name: 'Edit expense' })
      expect(within(again).getByLabelText('Amount')).toHaveValue('10.00')
      await user.click(within(again).getByRole('button', { name: /^Split by/ }))
      expect(field(/Alex/)).toHaveValue(want[0])
      expect(field(/Ben/)).toHaveValue(want[1])
      await user.click(
        within(again).getByRole('button', { name: 'Save changes' }),
      )
      expect(actions.update).toHaveBeenCalledTimes(2)
      expect(actions.update.mock.calls[1]![1]).toMatchObject({
        p_expected_version: 3,
        p_split_type: actions.update.mock.calls[0]![1].p_split_type,
        p_split_values: actions.update.mock.calls[0]![1].p_split_values,
      })
    },
  )

  it('a restored retry that no longer allocates changes no balance or suggestion while held, and is sent as stored', async () => {
    const user = userEvent.setup()
    const GONE = id(3)
    const stored = {
      p_group_id: group.id,
      p_request_id: id(78),
      p_amount_minor: '9000',
      p_currency: 'USD',
      p_payer_member_id: ALEX,
      // A participant no longer in the group: no allocation here.
      p_participant_ids: [ALEX, BEN, GONE],
      p_occurred_on: '2024-03-10',
      p_category_id: FOOD,
      p_description: 'Dinner',
      p_notes: null,
      p_split_type: 'equal',
      p_expense_id: dinner.id,
      p_expected_version: 2,
    }
    localStorage.setItem(
      `expense-splitter:edit-expense:${dinner.id}:${ctx.userId}:${ctx.groupId}:${stored.p_request_id}`,
      JSON.stringify({ userId: ctx.userId, args: stored, sentAt: 'x' }),
    )
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${dinner.id}`
    const { rerender } = render(<Page activity={snapshot} settle />)
    const before = yourBalance().textContent
    const nets = screen.getByTestId('settle-nets').textContent
    const suggestions = screen.getByRole('region', {
      name: /Suggested settlements/,
    }).textContent
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    // Stored without an epoch; retried against the reviewed one (#173).
    expect(actions.update).toHaveBeenCalledWith(ctx.userId, {
      ...stored,
      p_expected_epoch: 0,
    })
    expect(yourBalance().textContent).toBe(before)
    expect(screen.getByTestId('settle-nets').textContent).toBe(nets)
    expect(
      screen.getByRole('region', { name: /Suggested settlements/ }).textContent,
    ).toBe(suggestions)
    // Still in flight: the row's controls wait for it.
    await openRow(user, 'Dinner')
    expect(screen.getByRole('button', { name: 'Edit Dinner' })).toBeDisabled()
    // Saved: with no row to show, editing stays blocked until the snapshot
    // has it, so focus can't go to the disabled Edit: the Activity heading.
    await act(async () =>
      resolve({
        status: 'saved',
        result: {
          expense_id: dinner.id,
          replayed: false,
          ledger_revision: '6',
          currency: 'USD',
          amount_minor: '9000',
          group_amount_minor: '9000',
          version: 3,
          shares: [],
        },
      }),
    )
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
    nav.search = ''
    rerender(<Page activity={snapshot} settle />)
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Activity' })).toHaveFocus(),
    )
    const edit = screen.getByRole('button', { name: 'Edit Dinner' })
    expect(edit).toBeDisabled()
    expect(edit).toHaveAccessibleDescription('Saving changes to this expense…')
    // The snapshot reaches revision 6: editing is available again.
    const reconciled = snapshot.map((a) =>
      a.id === dinner.id ? { ...dinner, amount: 9000n, version: 3 } : a,
    )
    rerender(<Page activity={reconciled} revision="6" settle />)
    expect(screen.getByRole('button', { name: 'Edit Dinner' })).toBeEnabled()
  })

  it('a stale ?edit= link to an expense whose delete was acknowledged says it is gone', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockResolvedValue({
      status: 'deleted',
      result: { expense_id: dinner.id, replayed: false, ledger_revision: '6' },
    })
    const { rerender } = render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    await waitFor(() => expect(actions.deleteExpense).toHaveBeenCalled())
    // Before the snapshot (still at 5) catches up.
    nav.search = `edit=${dinner.id}`
    rerender(<Page activity={snapshot} />)
    const sheet = screen.getByRole('region', { name: 'Edit expense' })
    expect(sheet).toHaveTextContent(
      'This expense no longer exists. Someone may have deleted it.',
    )
    expect(within(sheet).queryByLabelText('Amount')).toBeNull()
    expect(
      within(sheet).queryByRole('button', { name: 'Save changes' }),
    ).toBeNull()
  })

  it('the settle form caps payments with the same overlaid balances the suggestions use', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockReturnValue(new Promise(() => {}))
    render(<Page activity={snapshot} settle />)
    const nets = () => screen.getByTestId('settle-nets')
    // Snapshot: Alex +5, Ben -5.
    expect(nets()).toHaveTextContent('Alex 500; Ben -500')
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    // Without Dinner (Alex paid 30, split 15/15): Alex -10, Ben +10.
    expect(nets()).toHaveTextContent('Alex -1000; Ben 1000')
    expect(yourBalance()).toHaveTextContent('$10.00')
    const suggested = screen.getByRole('region', {
      name: /Suggested settlements/,
    })
    expect(suggested).toHaveTextContent('$10.00')
  })

  it('shows no controls until the snapshot says the RPCs exist', async () => {
    const user = userEvent.setup()
    render(<Page activity={snapshot} enabled={false} />)
    await openRow(user, 'Dinner')
    expect(screen.queryByRole('button', { name: /Edit|Delete/ })).toBeNull()
  })

  it('a settlement stays deletable with no expenses left', () => {
    render(<Page activity={[payback]} />)
    expect(
      screen.getByRole('button', { name: /Delete settlement/ }),
    ).toBeVisible()
  })

  it('saves optimistically against the version it opened, then closes', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${dinner.id}`
    const changes = vi.fn()
    const stop = onLedgerChange(ctx.userId, changes)
    render(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    const amount = within(sheet).getByLabelText('Amount')
    expect(amount).toHaveValue('30.00')
    expect(amount).toHaveFocus()
    expect(sheet).toHaveTextContent(
      'A settlement was recorded after this expense',
    )
    await user.clear(amount)
    await user.type(amount, '50')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )

    // The row and the balance change before the server answers.
    expect(within(activityList()).getByText('$50.00')).toBeVisible()
    // Alex: paid 50, owes 25 + 5, received 5 → +15.
    expect(yourBalance()).toHaveTextContent('$15.00')
    expect(actions.update).toHaveBeenCalledWith(ctx.userId, {
      p_group_id: group.id,
      p_request_id: expect.any(String),
      p_amount_minor: '5000',
      p_currency: 'USD',
      p_payer_member_id: ALEX,
      p_participant_ids: [ALEX, BEN],
      p_occurred_on: '2024-03-10',
      p_category_id: FOOD,
      p_description: 'Dinner',
      p_notes: null,
      p_split_type: 'equal',
      p_expense_id: dinner.id,
      p_expected_version: 2,
      // The epoch it was reviewed against (#173).
      p_expected_epoch: 0,
    })
    await act(async () =>
      resolve({
        status: 'saved',
        result: {
          expense_id: dinner.id,
          replayed: false,
          ledger_revision: '6',
          currency: 'USD',
          amount_minor: '5000',
          group_amount_minor: '5000',
          version: 3,
          shares: [],
        },
      }),
    )
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
    // A confirmed change, for a guest's save nudge (#18 part C).
    expect(changes).toHaveBeenCalledTimes(1)
    stop()
  })

  it('rolls the row and balances back when the save is refused', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValue({
      status: 'rejected',
      code: 'DESCRIPTION_INVALID',
      field: 'description',
      message: 'Add a description.',
    })
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.clear(within(sheet).getByLabelText('Amount'))
    await user.type(within(sheet).getByLabelText('Amount'), '50')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() =>
      expect(within(sheet).getByLabelText('Description')).toHaveFocus(),
    )
    expect(within(activityList()).getByText('$30.00')).toBeVisible()
    expect(yourBalance()).toHaveTextContent('$5.00')
    // The draft is kept.
    expect(within(sheet).getByLabelText('Amount')).toHaveValue('50')
  })

  it('on a conflict, shows what saving mine overwrites, then saves against the latest version', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({
      status: 'conflict',
      currentVersion: 3,
    })
    nav.search = `edit=${dinner.id}`
    const { rerender } = render(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.clear(within(sheet).getByLabelText('Amount'))
    await user.type(within(sheet).getByLabelText('Amount'), '50')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    const panel = await screen.findByRole('group', {
      name: 'Conflicting change',
    })
    expect(panel).toHaveTextContent('Loading their version')
    expect(nav.refresh).toHaveBeenCalled()
    expect(within(activityList()).getByText('$30.00')).toBeVisible()

    // The refresh brings their version (v3): they renamed it.
    const theirs = { ...dinner, description: 'Dinner at Ichiran', version: 3 }
    rerender(<Page activity={[payback, taxi, theirs]} revision="6" />)
    const table = within(panel).getByRole('table', {
      name: 'Saving yours replaces their values:',
    })
    expect(
      within(table).getByRole('row', { name: /Amount/ }),
    ).toHaveTextContent('Amount$30.00$50.00')
    expect(
      within(table).getByRole('row', { name: /Description/ }),
    ).toHaveTextContent('DescriptionDinner at IchiranDinner')
    // Still my draft.
    expect(within(sheet).getByLabelText('Amount')).toHaveValue('50')

    actions.update.mockReturnValue(new Promise(() => {}))
    await user.click(
      within(panel).getByRole('button', { name: 'Save mine anyway' }),
    )
    expect(actions.update).toHaveBeenLastCalledWith(
      ctx.userId,
      expect.objectContaining({
        p_expected_version: 3,
        p_description: 'Dinner',
        p_amount_minor: '5000',
      }),
    )
  })

  it('"Use theirs" loads the latest version into the form', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({
      status: 'conflict',
      currentVersion: 3,
    })
    nav.search = `edit=${dinner.id}`
    const { rerender } = render(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.type(within(sheet).getByLabelText('Description'), '!')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    await screen.findByRole('group', { name: 'Conflicting change' })
    const theirs = { ...dinner, description: 'Dinner at Ichiran', version: 3 }
    rerender(<Page activity={[payback, taxi, theirs]} revision="6" />)
    await user.click(screen.getByRole('button', { name: 'Use theirs' }))
    expect(within(sheet).getByLabelText('Description')).toHaveValue(
      'Dinner at Ichiran',
    )
    expect(
      screen.queryByRole('group', { name: 'Conflicting change' }),
    ).toBeNull()
  })

  it('says so when the expense was deleted meanwhile', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValue({ status: 'gone' })
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    expect(
      await screen.findByRole('group', { name: 'Conflicting change' }),
    ).toHaveTextContent(
      'Someone deleted this expense while you were editing it.',
    )
  })
})

describe('review round 1', () => {
  const saved = (version = 3) => ({
    status: 'saved',
    result: {
      expense_id: dinner.id,
      replayed: false,
      ledger_revision: '6',
      currency: 'USD',
      amount_minor: '5000',
      group_amount_minor: '5000',
      version,
      shares: [],
    },
  })

  it('a late save of A neither closes B nor rebuilds the URL from old params', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${dinner.id}`
    const { rerender } = render(<Page activity={snapshot} />)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    // The user moves on to another expense while A is saving.
    nav.search = `edit=${taxi.id}&from=2024-01-01`
    rerender(<Page activity={snapshot} />)
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    expect(within(sheet).getByLabelText('Description')).toHaveValue('Taxi')
    await act(async () => resolve(saved()))
    expect(nav.replace).not.toHaveBeenCalled()
    expect(within(sheet).getByLabelText('Description')).toHaveValue('Taxi')
  })

  it('closing after a save keeps the current query', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValue(saved())
    nav.search = `from=2024-01-01&edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() =>
      expect(nav.replace).toHaveBeenCalledWith('/groups/g1?from=2024-01-01', {
        scroll: false,
      }),
    )
  })

  it('an unconfirmed edit survives a reload and is retried with the same id and payload', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({ status: 'unknown' })
    nav.search = `edit=${dinner.id}`
    const first = render(<Page activity={snapshot} />)
    const amount = () => screen.getByLabelText('Amount')
    await user.clear(amount())
    await user.type(amount(), '50')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText(/couldn't confirm the save/)
    const sentArgs = actions.update.mock.calls[0]![1]
    first.unmount()

    actions.update.mockReturnValue(new Promise(() => {}))
    render(<Page activity={snapshot} />)
    await waitFor(() => expect(amount()).toHaveValue('50.00'))
    expect(screen.getByText(/earlier save of these changes/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(actions.update).toHaveBeenLastCalledWith(ctx.userId, sentArgs)
  })

  it('an edited draft after an unknown outcome is validated first, never built', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({ status: 'unknown' })
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText(/couldn't confirm the save/)
    await user.clear(screen.getByLabelText('Amount'))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveFocus())
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(/./)
    expect(actions.update).toHaveBeenCalledTimes(1)
  })

  it('a delete retried after an unknown outcome reuses its request', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockResolvedValueOnce({ status: 'unknown' })
    const first = render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    await screen.findByRole('group', { name: 'Change not made' })
    const sentArgs = actions.deleteExpense.mock.calls[0]![1]
    first.unmount()

    actions.deleteExpense.mockReturnValue(new Promise(() => {}))
    render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    expect(actions.deleteExpense).toHaveBeenLastCalledWith(ctx.userId, sentArgs)
  })

  it('an edit that leaves the filtered results leaves the list at once', async () => {
    const user = userEvent.setup()
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${dinner.id}`
    render(
      <Page
        activity={snapshot}
        filters={{ ...DEFAULT_FILTERS, category: 'Food & Drink' }}
      />,
    )
    expect(within(activityList()).getByText('Dinner')).toBeVisible()
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    await user.selectOptions(within(sheet).getByLabelText('Category'), 'Gear')
    await user.click(
      within(sheet).getByRole('button', { name: 'Save changes' }),
    )
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
    expect(within(activityList()).getByText('Taxi')).toBeVisible()
  })

  it('the covered sticky Add button is inert while the edit sheet is open', () => {
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    expect(document.getElementById('sticky-add')).toHaveAttribute('inert')
  })

  it('and not while no sheet is open', () => {
    render(<Page activity={snapshot} />)
    expect(document.getElementById('sticky-add')).not.toHaveAttribute('inert')
  })
})

describe('review round 2', () => {
  const conflictAt = (currentVersion: number | null) => ({
    status: 'conflict',
    currentVersion,
  })
  const restore = (args: Record<string, unknown>) =>
    localStorage.setItem(
      `expense-splitter:edit-expense:${dinner.id}:${ctx.userId}:${ctx.groupId}:${args.p_request_id}`,
      JSON.stringify({
        userId: ctx.userId,
        args,
        sentAt: '2024-12-01T00:00:00Z',
      }),
    )
  const v1Request = {
    p_group_id: group.id,
    p_request_id: id(77),
    p_amount_minor: '4000',
    p_currency: 'USD',
    p_payer_member_id: ALEX,
    p_participant_ids: [ALEX, BEN],
    p_occurred_on: '2024-03-10',
    p_category_id: FOOD,
    p_description: 'Dinner',
    p_notes: null,
    p_split_type: 'equal',
    p_expense_id: dinner.id,
    p_expected_version: 1,
  }
  // The page already holds v2: someone else saved after the request.
  const v2 = { ...dinner, description: 'Dinner (v2)', version: 2 }

  it('an edited restored request is still sent against ITS version', async () => {
    const user = userEvent.setup()
    restore(v1Request)
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${dinner.id}`
    render(<Page activity={[payback, taxi, v2]} />)
    await waitFor(() =>
      expect(screen.getByLabelText('Amount')).toHaveValue('40.00'),
    )
    await user.clear(screen.getByLabelText('Amount'))
    await user.type(screen.getByLabelText('Amount'), '45')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(actions.update).toHaveBeenLastCalledWith(
      ctx.userId,
      expect.objectContaining({
        p_amount_minor: '4500',
        p_expected_version: 1,
        p_request_id: expect.not.stringMatching(id(77)),
      }),
    )
  })

  it.each([
    ['with', 2],
    ['without', null],
  ])(
    'a restored request refused against an already-loaded newer version shows their values at once (%s the current version)',
    async (_, current) => {
      const user = userEvent.setup()
      restore(v1Request)
      actions.update.mockResolvedValue(conflictAt(current))
      nav.search = `edit=${dinner.id}`
      render(<Page activity={[payback, taxi, v2]} />)
      await waitFor(() =>
        expect(screen.getByLabelText('Amount')).toHaveValue('40.00'),
      )
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      expect(actions.update).toHaveBeenLastCalledWith(ctx.userId, {
        ...v1Request,
        p_expected_epoch: 0,
      })
      const panel = await screen.findByRole('group', {
        name: 'Conflicting change',
      })
      expect(panel).not.toHaveTextContent('Loading their version')
      expect(
        within(panel).getByRole('row', { name: /Description/ }),
      ).toHaveTextContent('Dinner (v2)')
      actions.update.mockReturnValue(new Promise(() => {}))
      await user.click(
        within(panel).getByRole('button', { name: 'Save mine anyway' }),
      )
      expect(actions.update).toHaveBeenLastCalledWith(
        ctx.userId,
        expect.objectContaining({ p_expected_version: 2 }),
      )
    },
  )

  it('after an edit drops its row out of the filters, focus goes to the Activity heading', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValue({
      status: 'saved',
      result: {
        expense_id: dinner.id,
        replayed: false,
        ledger_revision: '6',
        currency: 'USD',
        amount_minor: '3000',
        group_amount_minor: '3000',
        version: 3,
        shares: [],
      },
    })
    nav.search = `edit=${dinner.id}`
    const filters = { ...DEFAULT_FILTERS, category: 'Food & Drink' }
    const { rerender } = render(<Page activity={snapshot} filters={filters} />)
    await user.selectOptions(screen.getByLabelText('Category'), 'Gear')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(nav.replace).toHaveBeenCalled())
    // The router closes the sheet.
    nav.search = ''
    rerender(<Page activity={snapshot} filters={filters} />)
    expect(screen.getByRole('heading', { name: 'Activity' })).toHaveFocus()
  })
})

// #180: every sheet is a dialog; below lg, where it overlays the page, a
// modal one (the page around it inert, its live regions kept).
describe('the sheets as dialogs', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia')
  })

  async function openEdit(user: ReturnType<typeof userEvent.setup>) {
    const { rerender } = render(<Page activity={snapshot} />)
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Edit Dinner' }))
    nav.search = `edit=${dinner.id}`
    rerender(<Page activity={snapshot} />)
    return {
      rerender,
      sheet: screen.getByRole('dialog', { name: 'Edit expense' }),
    }
  }

  it('below lg the editor is modal: the page is inert, focus stays in it, Close releases it', async () => {
    mockSideColumn(false)
    const user = userEvent.setup()
    const { rerender, sheet } = await openEdit(user)
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(sheet.closest('[inert]')).toBeNull()
    expect(activityList().closest('[inert]')).not.toBeNull()
    expect(yourBalance().closest('[inert]')).not.toBeNull()
    // Nothing outside it takes focus; it holds focus itself.
    expect(reachableOutside(sheet)).toEqual([])
    expect(sheet.contains(document.activeElement)).toBe(true)
    // The live regions outside it still announce.
    expect(document.querySelectorAll('[aria-live]').length).toBeGreaterThan(0)
    expect(silencedLiveRegions(sheet)).toEqual([])

    await user.click(
      screen.getByRole('button', { name: 'Close the edit expense form' }),
    )
    nav.search = ''
    rerender(<Page activity={snapshot} />)
    expect(document.querySelector('[inert]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit Dinner' })).toHaveFocus()
  })

  it('Escape releases the page too and returns focus to Edit', async () => {
    mockSideColumn(false)
    const user = userEvent.setup()
    const { rerender } = await openEdit(user)
    await user.keyboard('{Escape}')
    nav.search = ''
    rerender(<Page activity={snapshot} />)
    expect(document.querySelector('[inert]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit Dinner' })).toHaveFocus()
  })

  it('from lg the editor is a non-modal dialog: nothing but the covered sticky Add is inert', async () => {
    mockSideColumn(true)
    const user = userEvent.setup()
    const { sheet } = await openEdit(user)
    expect(sheet).not.toHaveAttribute('aria-modal')
    expect(
      [...document.querySelectorAll('[inert]')].map((el) => el.id),
    ).toEqual(['sticky-add'])
    expect(reachableOutside(sheet)).toContain(
      screen.getByRole('button', { name: 'Edit Dinner' }),
    )
  })

  it('follows a resize across lg while open', async () => {
    const media = mockSideColumn(true)
    const user = userEvent.setup()
    const { sheet } = await openEdit(user)
    const edit = screen.getByRole('button', { name: 'Edit Dinner' })
    edit.focus()
    media.resize(false)
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(reachableOutside(sheet)).toEqual([])
    // Focus left on the page behind moves into the sheet.
    expect(sheet.contains(document.activeElement)).toBe(true)
    media.resize(true)
    expect(sheet).not.toHaveAttribute('aria-modal')
    expect(activityList().closest('[inert]')).toBeNull()
  })

  it('closing an editor opened from a link moves focus to the page, not <body>', async () => {
    mockSideColumn(false)
    const user = userEvent.setup()
    nav.search = `edit=${dinner.id}`
    const { rerender } = render(<Page activity={snapshot} />)
    expect(
      screen.getByRole('dialog', { name: 'Edit expense' }),
    ).toHaveAttribute('aria-modal', 'true')
    await user.keyboard('{Escape}')
    nav.search = ''
    rerender(<Page activity={snapshot} />)
    expect(document.querySelector('[inert]')).toBeNull()
    // Its row is collapsed, so its Edit isn't shown: the Activity heading.
    expect(screen.getByRole('heading', { name: 'Activity' })).toHaveFocus()
  })

  it('a link with both ?add=expense and ?edit= opens only the add sheet', () => {
    mockSideColumn(false)
    nav.search = `add=expense&edit=${dinner.id}`
    render(<Page activity={snapshot} addSheet />)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(
      screen.getByRole('dialog', { name: 'Add an expense' }),
    ).toHaveAttribute('aria-modal', 'true')
  })

  for (const wide of [false, true]) {
    it(`the add sheet is a dialog, modal only below lg (${wide ? 'lg' : 'below lg'})`, () => {
      mockSideColumn(wide)
      nav.search = 'add=expense'
      const { unmount } = render(<Page activity={snapshot} addSheet />)
      const sheet = screen.getByRole('dialog', { name: 'Add an expense' })
      if (wide) expect(sheet).not.toHaveAttribute('aria-modal')
      else expect(sheet).toHaveAttribute('aria-modal', 'true')
      expect(Boolean(activityList().closest('[inert]'))).toBe(!wide)
      expect(silencedLiveRegions(sheet)).toEqual([])
      unmount()
      expect(document.querySelector('[inert]')).toBeNull()
    })
  }
})

const ALL = ['equal', 'exact', 'percentage', 'shares'] as const

describe('editing the currency (#165, stories 86/88)', () => {
  const HOUR = 3_600_000
  /** fx_pair's answer for a fresh pair. */
  const pair = (rate: string) => {
    const updated = Date.now() - HOUR
    return {
      status: 'ok',
      pair: {
        rate,
        snapshot_id: '7',
        provider_updated_at: new Date(updated).toISOString(),
        next_update_at: new Date(updated + 24 * HOUR).toISOString(),
      },
    }
  }
  // €20.00 at a manual 1.25: $25.00, $12.50 each.
  const museum = expense(14, 'Museum', ALEX, 0n, {
    currency: 'EUR',
    amount: 2000n,
    groupAmount: 2500n,
    fxRate: '1.25',
    fxQuote: 'USD',
    fx: { source: 'manual', providerTs: null, staleAtSave: false },
    splits: [ALEX, BEN].map((memberId) => ({
      expenseId: id(14),
      memberId,
      share: 1000n,
      owed: 1250n,
    })),
  })
  const sheet = () => screen.getByRole('dialog', { name: 'Edit expense' })
  const currency = () =>
    within(sheet()).getByRole('combobox', { name: /^Currency:/ })
  const rateInput = () => within(sheet()).getByLabelText(/^Exchange rate/)
  const lastArgs = () =>
    actions.update.mock.calls.at(-1)![1] as Record<string, unknown>
  const saved = (over: Record<string, unknown> = {}) => ({
    status: 'saved',
    result: {
      expense_id: museum.id,
      replayed: false,
      ledger_revision: '6',
      currency: 'EUR',
      amount_minor: '4000',
      group_amount_minor: '5000',
      fx_rate: '1.25',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
      version: 3,
      shares: [],
      ...over,
    },
  })

  it('opens in its own currency and keeps the saved rate, with no market rate at all', async () => {
    const user = userEvent.setup()
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    nav.search = `edit=${museum.id}`
    render(<Page activity={[museum]} />)
    expect(currency()).toHaveValue('EUR')
    await waitFor(() =>
      expect(sheet()).toHaveTextContent('Saved rate kept · Manual rate'),
    )
    expect(sheet()).toHaveTextContent('≈ $25.00')
    expect(sheet()).toHaveTextContent('1 EUR = 1.25 USD')
    // Not required: the saved rate needs no market one.
    expect(rateInput()).not.toBeVisible()
    const amount = within(sheet()).getByLabelText('Amount')
    await user.clear(amount)
    await user.type(amount, '40')
    expect(sheet()).toHaveTextContent('≈ $50.00')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(lastArgs()).toMatchObject({
      p_currency: 'EUR',
      p_amount_minor: '4000',
    })
    expect(lastArgs()).not.toHaveProperty('p_manual_rate')
    // Optimistic, at the saved rate: Alex paid $50, owes $25.
    expect(yourBalance()).toHaveTextContent('$25.00')
    await act(async () => resolve(saved()))
    await waitFor(() =>
      expect(
        document.querySelector('p.sr-only[aria-live="polite"][aria-atomic]'),
      ).toHaveTextContent('Saved changes to Museum, €40.00 (≈ $50.00).'),
    )
  })

  it('a typed rate replaces the saved one; Keep the saved rate goes back to it', async () => {
    const user = userEvent.setup()
    fx.mockResolvedValue(pair('1.1'))
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${museum.id}`
    render(<Page activity={[museum]} />)
    await user.click(within(sheet()).getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.50')
    expect(sheet()).toHaveTextContent('≈ $30.00')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Keep the saved rate' }),
    )
    expect(rateInput()).toHaveValue('')
    expect(sheet()).toHaveTextContent('Saved rate kept')
    await user.click(within(sheet()).getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.50')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(lastArgs()).toMatchObject({
      p_currency: 'EUR',
      p_manual_rate: '1.5',
    })
  })

  it('switching currency drops a typed rate and the saved one; switching back keeps the saved one again', async () => {
    const user = userEvent.setup()
    fx.mockImplementation(async (from: string) =>
      from === 'GBP' ? pair('1.3') : pair('1.1'),
    )
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${museum.id}`
    render(<Page activity={[museum]} />)
    await user.click(within(sheet()).getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.5')
    await user.selectOptions(currency(), 'GBP')
    // The GBP market rate, not the typed EUR one nor the saved one.
    await waitFor(() =>
      expect(sheet()).toHaveTextContent('Market rate, updated 1 hour ago'),
    )
    expect(sheet()).toHaveTextContent('1 GBP = 1.3 USD')
    expect(sheet()).toHaveTextContent('≈ $26.00')
    expect(rateInput()).toHaveValue('')
    expect(sheet()).not.toHaveTextContent('Saved rate kept')
    await user.selectOptions(currency(), 'EUR')
    await waitFor(() => expect(sheet()).toHaveTextContent('Saved rate kept'))
    expect(sheet()).toHaveTextContent('≈ $25.00')
    await user.selectOptions(currency(), 'GBP')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(lastArgs()).toMatchObject({ p_currency: 'GBP' })
    expect(lastArgs()).not.toHaveProperty('p_manual_rate')
  })

  it('back to the group currency: no rate at all, the identity row at once', async () => {
    const user = userEvent.setup()
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${museum.id}`
    render(<Page activity={[museum]} />)
    await user.click(within(sheet()).getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.5')
    await user.selectOptions(currency(), 'USD')
    expect(within(sheet()).queryByLabelText(/^Exchange rate/)).toBeNull()
    expect(sheet()).not.toHaveTextContent('≈')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(lastArgs()).toMatchObject({
      p_currency: 'USD',
      p_amount_minor: '2000',
    })
    expect(lastArgs()).not.toHaveProperty('p_manual_rate')
    // $20.00 now: Alex paid 20, owes 10.
    expect(yourBalance()).toHaveTextContent('$10.00')
  })

  it('into a currency with no market rate: the rate is required, then sent as typed', async () => {
    const user = userEvent.setup()
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    await user.selectOptions(currency(), 'EUR')
    await waitFor(() => expect(rateInput()).toBeVisible())
    expect(rateInput()).toBeRequired()
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(actions.update).not.toHaveBeenCalled()
    expect(rateInput()).toHaveFocus()
    expect(rateInput()).toHaveAccessibleDescription(
      expect.stringContaining('There is no market rate for this currency.'),
    )
    await user.type(rateInput(), '1.10')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(lastArgs()).toMatchObject({
      p_currency: 'EUR',
      p_amount_minor: '3000',
      p_manual_rate: '1.1',
    })
  })

  it('FX_RATE_REQUIRED from the server (the rate read failed): the rate field, focused', async () => {
    const user = userEvent.setup()
    fx.mockResolvedValue({ status: 'error' })
    actions.update.mockResolvedValue({
      status: 'rejected',
      code: 'FX_RATE_REQUIRED',
      field: 'rate',
      message:
        'There is no market rate for this currency. Enter the rate you used.',
    })
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    await user.selectOptions(currency(), 'EUR')
    await waitFor(() =>
      expect(sheet()).toHaveTextContent("Couldn't load the market rate."),
    )
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() => expect(rateInput()).toHaveFocus())
    expect(within(activityList()).getByText('$30.00')).toBeVisible()
  })

  it('says what the conversion came to when the rate moved since the preview', async () => {
    const user = userEvent.setup()
    fx.mockResolvedValue(pair('1.25'))
    actions.update.mockResolvedValue(
      saved({
        amount_minor: '3000',
        group_amount_minor: '3900',
        currency: 'EUR',
      }),
    )
    nav.search = `edit=${dinner.id}`
    render(<Page activity={snapshot} />)
    await user.selectOptions(currency(), 'EUR')
    await waitFor(() => expect(sheet()).toHaveTextContent('≈ $37.50'))
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() =>
      expect(
        document.querySelector('p.sr-only[aria-live="polite"][aria-atomic]'),
      ).toHaveTextContent(
        'Saved changes to Dinner, €30.00 (≈ $39.00). Saved at the current rate: $39.00 (the preview said $37.50).',
      ),
    )
  })

  it('a stale version: the panel shows the currency and rate saving mine replaces, and Save mine goes over theirs', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({
      status: 'conflict',
      currentVersion: 3,
    })
    nav.search = `edit=${museum.id}`
    const { rerender } = render(<Page activity={[museum]} />)
    await user.click(within(sheet()).getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.5')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    const panel = await screen.findByRole('group', {
      name: 'Conflicting change',
    })
    // They moved it to GBP at their own rate meanwhile.
    const theirs: ExpenseItem = {
      ...museum,
      currency: 'GBP',
      fxRate: '1.3',
      groupAmount: 2600n,
      version: 3,
    }
    rerender(<Page activity={[theirs]} revision="6" />)
    const table = within(panel).getByRole('table', {
      name: 'Saving yours replaces their values:',
    })
    expect(
      within(table).getByRole('row', { name: /Amount/ }),
    ).toHaveTextContent('Amount£20.00€20.00')
    expect(within(table).getByRole('row', { name: /Rate/ })).toHaveTextContent(
      'Rate1 GBP = 1.3 USD1 EUR = 1.5 USD',
    )
    actions.update.mockReturnValue(new Promise(() => {}))
    await user.click(
      within(panel).getByRole('button', { name: 'Save mine anyway' }),
    )
    expect(lastArgs()).toMatchObject({
      p_expected_version: 3,
      p_currency: 'EUR',
      p_manual_rate: '1.5',
    })
  })

  it('"Use theirs" in another currency keeps THEIR saved rate', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({
      status: 'conflict',
      currentVersion: 3,
    })
    nav.search = `edit=${museum.id}`
    const { rerender } = render(<Page activity={[museum]} />)
    await user.type(within(sheet()).getByLabelText('Description'), '!')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await screen.findByRole('group', { name: 'Conflicting change' })
    const theirs: ExpenseItem = {
      ...museum,
      currency: 'GBP',
      fxRate: '1.3',
      groupAmount: 2600n,
      fx: { source: 'market', providerTs: null, staleAtSave: true },
      version: 3,
    }
    rerender(<Page activity={[theirs]} revision="6" />)
    await user.click(screen.getByRole('button', { name: 'Use theirs' }))
    expect(currency()).toHaveValue('GBP')
    await waitFor(() =>
      expect(sheet()).toHaveTextContent(
        'Saved rate kept · Market rate · outdated when saved',
      ),
    )
    expect(sheet()).toHaveTextContent('≈ $26.00')
  })

  it('a row saved before a rebase keeps its rate to the old currency, composed on read', async () => {
    const old: ExpenseItem = { ...museum, fxQuote: 'GBP' }
    nav.search = `edit=${old.id}`
    render(<Page activity={[old]} />)
    await waitFor(() =>
      expect(sheet()).toHaveTextContent(
        'Saved rate kept · Manual rate · converted to USD after a currency change',
      ),
    )
    expect(sheet()).toHaveTextContent('1 EUR = 1.25 GBP')
    expect(sheet()).not.toHaveTextContent('≈')
  })

  // ¥3,000 at 0.007 = $21.00 at epoch 0, split 1:2 exactly.
  const izakaya = (patch: Partial<ExpenseItem> = {}) =>
    expense(31, 'Izakaya', ALEX, 0n, {
      currency: 'JPY',
      amount: 3000n,
      groupAmount: 2100n,
      fxRate: '0.007',
      fxQuote: 'USD',
      fxEpoch: 0,
      fx: { source: 'market', providerTs: null, staleAtSave: false },
      splitType: 'exact',
      splits: [
        [ALEX, 1000n, 700n, '1000'],
        [BEN, 2000n, 1400n, '2000'],
      ].map(([memberId, share, owed, inputValue]) => ({
        expenseId: id(31),
        memberId: memberId as string,
        share: share as bigint,
        owed: owed as bigint,
        inputValue: inputValue as string,
      })),
      ...patch,
    })
  const answer = (over: Record<string, unknown>) => ({
    status: 'saved',
    result: {
      expense_id: id(31),
      replayed: false,
      ledger_revision: '6',
      currency: 'JPY',
      amount_minor: '3000',
      group_amount_minor: '2100',
      fx_rate: '0.007',
      fx_source: 'market',
      fx_provider_ts: null,
      fx_stale_at_save: false,
      fx_quote_ccy: 'USD',
      fx_epoch: 0,
      effective_group_amount_minor: '2100',
      version: 3,
      shares: [
        { member_id: ALEX, share_minor: '1000', owed_minor: '700' },
        { member_id: BEN, share_minor: '2000', owed_minor: '1400' },
      ],
      ...over,
    },
  })
  const splitField = (name: RegExp) =>
    within(sheet()).getByLabelText(name, {
      selector: 'input[type="text"], input:not([type])',
    })

  it('#173 B: a row from before a round trip (USD→EUR→USD) is composed, not converted directly, though the codes match', async () => {
    nav.search = `edit=${id(31)}`
    render(
      <Page
        activity={[izakaya({ groupAmount: 2268n })]}
        splitTypes={ALL}
        epoch={2}
        rebases={[
          { epoch: 2, from: 'EUR', to: 'USD', rate: '1.2' },
          { epoch: 1, from: 'USD', to: 'EUR', rate: '0.9' },
        ]}
      />,
    )
    // $21.00 × 0.9 × 1.2 = $22.68, not $21.00.
    await waitFor(() => expect(sheet()).toHaveTextContent('≈ $22.68'))
    expect(sheet()).toHaveTextContent(
      'Saved rate kept · Market rate · converted to USD after a currency change',
    )
  })

  it('#173 C+D: reopening before the refresh starts from what the server saved, in the expense’s own scale', async () => {
    const user = userEvent.setup()
    // The preview says GBP at 1.25; the server saved it at 1.3 (the
    // cache moved meanwhile).
    fx.mockImplementation(async (from: string) =>
      from === 'GBP' ? pair('1.25') : { status: 'ok', pair: null },
    )
    actions.update.mockResolvedValue(
      answer({
        currency: 'GBP',
        amount_minor: '300000',
        group_amount_minor: '390000',
        fx_rate: '1.3',
        effective_group_amount_minor: '390000',
        shares: [
          { member_id: ALEX, share_minor: '100000', owed_minor: '130000' },
          { member_id: BEN, share_minor: '200000', owed_minor: '260000' },
        ],
      }),
    )
    nav.search = `edit=${id(31)}`
    const { rerender } = render(
      <Page activity={[izakaya()]} splitTypes={ALL} />,
    )
    await user.selectOptions(currency(), 'GBP')
    await waitFor(() => expect(sheet()).toHaveTextContent('≈ $3,750.00'))
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() => expect(nav.replace).toHaveBeenCalled())
    // The answer's balances: $3,900 paid, $1,300 owed.
    expect(yourBalance()).toHaveTextContent('$2,600.00')
    // Reopened before the snapshot has it.
    nav.search = ''
    rerender(<Page activity={[izakaya()]} splitTypes={ALL} />)
    nav.search = `edit=${id(31)}`
    rerender(<Page activity={[izakaya()]} splitTypes={ALL} />)
    expect(currency()).toHaveValue('GBP')
    await waitFor(() =>
      expect(sheet()).toHaveTextContent('Saved rate kept · Market rate'),
    )
    expect(sheet()).toHaveTextContent('1 GBP = 1.3 USD')
    expect(sheet()).toHaveTextContent('≈ $3,900.00')
    await user.click(within(sheet()).getByRole('button', { name: /^Split by/ }))
    expect(splitField(/Alex/)).toHaveValue('1000.00')
    expect(splitField(/Ben/)).toHaveValue('2000.00')
  })

  it('#173 C: a foreign exact split reopened before the refresh keeps its own scale (¥1,000 is not 10.00)', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValue(answer({}))
    nav.search = `edit=${id(31)}`
    const { rerender } = render(
      <Page activity={[izakaya()]} splitTypes={ALL} />,
    )
    await user.type(within(sheet()).getByLabelText('Description'), '!')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() => expect(nav.replace).toHaveBeenCalled())
    nav.search = ''
    rerender(<Page activity={[izakaya()]} splitTypes={ALL} />)
    nav.search = `edit=${id(31)}`
    rerender(<Page activity={[izakaya()]} splitTypes={ALL} />)
    await user.click(within(sheet()).getByRole('button', { name: /^Split by/ }))
    expect(splitField(/Alex/)).toHaveValue('1000')
    expect(splitField(/Ben/)).toHaveValue('2000')
  })

  it('#173 D: an answer the row can’t be rebuilt from keeps the expense busy until the snapshot has it', async () => {
    const user = userEvent.setup()
    // An older database: no epoch, no effective amount.
    const { result } = answer({})
    const older: Record<string, unknown> = { ...result }
    delete older.fx_epoch
    delete older.effective_group_amount_minor
    delete older.fx_quote_ccy
    actions.update.mockResolvedValue({ status: 'saved', result: older })
    nav.search = `edit=${id(31)}`
    const { rerender } = render(
      <Page activity={[izakaya()]} splitTypes={ALL} />,
    )
    await user.type(within(sheet()).getByLabelText('Description'), '!')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() => expect(nav.replace).toHaveBeenCalled())
    nav.search = ''
    rerender(<Page activity={[izakaya()]} splitTypes={ALL} />)
    await openRow(user, 'Izakaya')
    expect(screen.getByRole('button', { name: 'Edit Izakaya' })).toBeDisabled()
    // The snapshot catches up: editable again.
    rerender(
      <Page
        activity={[izakaya({ description: 'Izakaya!', version: 3 })]}
        splitTypes={ALL}
        revision="6"
      />,
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Edit Izakaya!' }),
      ).toBeEnabled(),
    )
  })

  it('#173 A: saved at an epoch the page hasn’t seen (a rebase in another tab): no ≈ in a currency it can’t name, busy until the snapshot has it', async () => {
    const user = userEvent.setup()
    fx.mockImplementation(async (from: string) =>
      from === 'GBP' ? pair('1.25') : { status: 'ok', pair: null },
    )
    // Resolved afresh at epoch 1, against EUR the page doesn't know yet.
    actions.update.mockResolvedValue(
      answer({
        currency: 'GBP',
        amount_minor: '300000',
        group_amount_minor: '345000',
        fx_rate: '1.15',
        fx_quote_ccy: 'EUR',
        fx_epoch: 1,
        effective_group_amount_minor: '345000',
        shares: [
          { member_id: ALEX, share_minor: '100000', owed_minor: '115000' },
          { member_id: BEN, share_minor: '200000', owed_minor: '230000' },
        ],
      }),
    )
    nav.search = `edit=${id(31)}`
    const { rerender } = render(
      <Page activity={[izakaya()]} splitTypes={ALL} />,
    )
    await user.selectOptions(currency(), 'GBP')
    await waitFor(() => expect(sheet()).toHaveTextContent('≈ $3,750.00'))
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    await waitFor(() =>
      expect(
        document.querySelector('p.sr-only[aria-live="polite"][aria-atomic]'),
      ).toHaveTextContent(/^Saved changes to Izakaya, £3,000\.00\.$/),
    )
    nav.search = ''
    rerender(<Page activity={[izakaya()]} splitTypes={ALL} />)
    await openRow(user, 'Izakaya')
    expect(screen.getByRole('button', { name: 'Edit Izakaya' })).toBeDisabled()
  })

  it('#173 E: a same-currency rate change by someone else is shown before "Save mine anyway" adopts it', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({
      status: 'conflict',
      currentVersion: 3,
    })
    nav.search = `edit=${museum.id}`
    const { rerender } = render(<Page activity={[museum]} />)
    await user.type(within(sheet()).getByLabelText('Description'), '!')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    const panel = await screen.findByRole('group', {
      name: 'Conflicting change',
    })
    // Still EUR, at their own 1.4 now.
    const theirs: ExpenseItem = {
      ...museum,
      fxRate: '1.4',
      groupAmount: 2800n,
      version: 3,
    }
    rerender(<Page activity={[theirs]} revision="6" />)
    await waitFor(() =>
      expect(panel).toHaveTextContent(
        'Saving yours keeps their saved rate, 1 EUR = 1.4 USD (≈ $28.00).',
      ),
    )
    let resolve!: (v: unknown) => void
    actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
    await user.click(
      within(panel).getByRole('button', { name: 'Save mine anyway' }),
    )
    expect(lastArgs()).toMatchObject({ p_expected_version: 3 })
    expect(lastArgs()).not.toHaveProperty('p_manual_rate')
    await act(async () =>
      resolve(
        saved({
          amount_minor: '2000',
          group_amount_minor: '2800',
          fx_rate: '1.4',
          fx_quote_ccy: 'USD',
          fx_epoch: 0,
          effective_group_amount_minor: '2800',
          version: 4,
          shares: [ALEX, BEN].map((member_id) => ({
            member_id,
            share_minor: '1000',
            owed_minor: '1400',
          })),
        }),
      ),
    )
    // Compared with what the panel said, not the first preview ($25.00).
    await waitFor(() =>
      expect(
        document.querySelector('p.sr-only[aria-live="polite"][aria-atomic]'),
      ).toHaveTextContent('Saved changes to Museum!, €20.00 (≈ $28.00).'),
    )
  })

  it('#173 r2 item 3: an exact-reciprocal round trip (USD→EUR 0.8, back at 1.25) still says the rate was converted onward', async () => {
    nav.search = `edit=${id(31)}`
    render(
      <Page
        activity={[izakaya()]}
        splitTypes={ALL}
        epoch={2}
        rebases={[
          { epoch: 2, from: 'EUR', to: 'USD', rate: '1.25' },
          { epoch: 1, from: 'USD', to: 'EUR', rate: '0.8' },
        ]}
      />,
    )
    await waitFor(() =>
      expect(sheet()).toHaveTextContent(
        'Saved rate kept · Market rate · converted to USD after a currency change',
      ),
    )
    expect(sheet()).toHaveTextContent('≈ $21.00')
  })

  it('#173 r2 item 1: the server refuses a save reviewed before a rebase; the notice shows, waits for the page, and the next save is reviewed', async () => {
    const user = userEvent.setup()
    actions.update.mockResolvedValueOnce({
      status: 'rebased',
      epoch: 1,
      currency: 'GBP',
    })
    nav.search = `edit=${museum.id}`
    const { rerender } = render(<Page activity={[museum]} />)
    await user.click(within(sheet()).getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.5')
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(lastArgs()).toMatchObject({
      p_expected_epoch: 0,
      p_manual_rate: '1.5',
    })
    const notice = await screen.findByRole('group', {
      name: 'Currency changed',
    })
    expect(notice).toHaveTextContent(
      'The group’s currency changed to GBP while you were editing.',
    )
    await waitFor(() => expect(notice).toHaveFocus())
    // The page doesn't have GBP yet: no continuing, no saving.
    const go = within(notice).getByRole('button', { name: 'Continue editing' })
    expect(go).toBeDisabled()
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(actions.update).toHaveBeenCalledTimes(1)
    // The refreshed snapshot: GBP at epoch 1.
    const rebased = { ...museum, groupAmount: 1250n }
    rerender(
      <Page
        activity={[rebased]}
        revision="6"
        currency="GBP"
        epoch={1}
        rebases={[{ epoch: 1, from: 'USD', to: 'GBP', rate: '0.5' }]}
      />,
    )
    await waitFor(() => expect(go).toBeEnabled())
    await user.click(go)
    // The USD rate is never reused against GBP.
    expect(rateInput()).toHaveValue('')
    await user.type(rateInput(), '0.9')
    actions.update.mockReturnValue(new Promise(() => {}))
    await user.click(
      within(sheet()).getByRole('button', { name: 'Save changes' }),
    )
    expect(actions.update).toHaveBeenCalledTimes(2)
    expect(lastArgs()).toMatchObject({
      p_expected_epoch: 1,
      p_manual_rate: '0.9',
    })
  })

  it('#173 r2 item 2: an unconfirmed edit restored after a rebase is reviewed first; its typed rate is never reused', async () => {
    const user = userEvent.setup()
    const stored = {
      p_group_id: group.id,
      p_request_id: id(79),
      p_amount_minor: '2000',
      p_currency: 'EUR',
      p_payer_member_id: ALEX,
      p_participant_ids: [ALEX, BEN],
      p_occurred_on: '2024-03-10',
      p_category_id: FOOD,
      p_description: 'Museum',
      p_notes: null,
      p_split_type: 'equal',
      p_manual_rate: '1.5',
      p_expense_id: museum.id,
      p_expected_version: 1,
      p_expected_epoch: 0,
    }
    localStorage.setItem(
      `expense-splitter:edit-expense:${museum.id}:${ctx.userId}:${ctx.groupId}:${stored.p_request_id}`,
      JSON.stringify({ userId: ctx.userId, args: stored, sentAt: 'x' }),
    )
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${museum.id}`
    render(
      <Page
        activity={[{ ...museum, groupAmount: 1250n }]}
        currency="GBP"
        epoch={1}
        rebases={[{ epoch: 1, from: 'USD', to: 'GBP', rate: '0.5' }]}
      />,
    )
    const notice = await screen.findByRole('group', {
      name: 'Currency changed',
    })
    // Untouched, but not retried before the review.
    await user.click(
      within(sheet()).getByRole('button', {
        name: /^(Save changes|Try again)$/,
      }),
    )
    expect(actions.update).not.toHaveBeenCalled()
    await user.click(
      within(notice).getByRole('button', { name: 'Continue editing' }),
    )
    // The USD rate is dropped: a new request, reviewed at epoch 1, with no
    // typed rate (the saved one is kept, composed).
    expect(rateInput()).toHaveValue('')
    await user.click(
      within(sheet()).getByRole('button', {
        name: /^(Save changes|Try again)$/,
      }),
    )
    expect(actions.update).toHaveBeenCalledTimes(1)
    expect(lastArgs()).toMatchObject({ p_expected_epoch: 1 })
    expect(lastArgs().p_request_id).not.toBe(stored.p_request_id)
    expect(lastArgs()).not.toHaveProperty('p_manual_rate')
  })

  it('#173 r2 item 2: an untouched restored edit with no typed rate retries under its own id after the review, so a committed one replays', async () => {
    const user = userEvent.setup()
    const stored = {
      p_group_id: group.id,
      p_request_id: id(80),
      p_amount_minor: '4000',
      p_currency: 'EUR',
      p_payer_member_id: ALEX,
      p_participant_ids: [ALEX, BEN],
      p_occurred_on: '2024-03-10',
      p_category_id: FOOD,
      p_description: 'Museum',
      p_notes: null,
      p_split_type: 'equal',
      p_expense_id: museum.id,
      p_expected_version: 1,
      p_expected_epoch: 0,
    }
    localStorage.setItem(
      `expense-splitter:edit-expense:${museum.id}:${ctx.userId}:${ctx.groupId}:${stored.p_request_id}`,
      JSON.stringify({ userId: ctx.userId, args: stored, sentAt: 'x' }),
    )
    actions.update.mockReturnValue(new Promise(() => {}))
    nav.search = `edit=${museum.id}`
    render(
      <Page
        activity={[{ ...museum, groupAmount: 1250n }]}
        currency="GBP"
        epoch={1}
        rebases={[{ epoch: 1, from: 'USD', to: 'GBP', rate: '0.5' }]}
      />,
    )
    const notice = await screen.findByRole('group', {
      name: 'Currency changed',
    })
    await user.click(
      within(notice).getByRole('button', { name: 'Continue editing' }),
    )
    await user.click(
      within(sheet()).getByRole('button', {
        name: /^(Save changes|Try again)$/,
      }),
    )
    expect(actions.update).toHaveBeenCalledWith(ctx.userId, {
      ...stored,
      p_expected_epoch: 1,
    })
  })

  /*
   * #173 round 3: retries across a currency change. A fake update_expense
   * either replays a committed first send's receipt (its own day's epoch,
   * or none on a legacy receipt) or writes now at the page's epoch. Each
   * case asserts the epoch on the wire, the announcement, and whether the
   * row is rebuilt from the answer or stays busy until the snapshot.
   */
  describe('retries across a currency change (#173 round 3)', () => {
    const GBP = {
      currency: 'GBP' as const,
      epoch: 1,
      rebases: [
        { epoch: 1, from: 'USD' as const, to: 'GBP' as const, rate: '0.5' },
      ],
    }
    const request = (epoch?: number) => ({
      p_group_id: group.id,
      p_request_id: id(81),
      p_amount_minor: '3000',
      p_currency: 'JPY',
      p_payer_member_id: ALEX,
      p_participant_ids: [ALEX, BEN],
      p_occurred_on: '2024-03-10',
      p_category_id: FOOD,
      p_description: 'Izakaya!',
      p_notes: null,
      p_split_type: 'exact',
      p_split_values: ['1000', '2000'],
      p_expense_id: id(31),
      p_expected_version: 1,
      ...(epoch !== undefined && { p_expected_epoch: epoch }),
    })
    // The first send's receipt, from epoch 0 (USD): $21.00.
    const receipt = (legacy: boolean) => {
      const r: Record<string, unknown> = {
        ...answer({ ledger_revision: '6', version: 2 }).result,
        replayed: true,
        ...(!legacy && { group_currency: 'USD', group_epoch: 0 }),
      }
      return r
    }
    // Written now, at the page's epoch (the kept rate composed).
    const written = (epoch: number) =>
      epoch === 0
        ? {
            ...answer({ version: 2 }).result,
            group_currency: 'USD',
            group_epoch: 0,
          }
        : {
            ...answer({
              version: 2,
              effective_group_amount_minor: '1050',
            }).result,
            group_currency: 'GBP',
            group_epoch: 1,
          }

    const CASES = (
      [
        'fresh',
        'retry same epoch',
        'retry after rebase',
        'legacy retry',
      ] as const
    ).flatMap((kind) =>
      (['committed', 'uncommitted'] as const).map((first) => ({ kind, first })),
    )

    it.each(CASES)('$kind × $first', async ({ kind, first }) => {
      const user = userEvent.setup()
      const rebased = kind === 'retry after rebase' || kind === 'legacy retry'
      const page = rebased
        ? GBP
        : { currency: 'USD' as const, epoch: 0, rebases: [] }
      const row = izakaya({ groupAmount: rebased ? 1050n : 2100n })
      if (kind !== 'fresh') {
        const stored = request(kind === 'legacy retry' ? undefined : 0)
        localStorage.setItem(
          `expense-splitter:edit-expense:${id(31)}:${ctx.userId}:${ctx.groupId}:${stored.p_request_id}`,
          JSON.stringify({ userId: ctx.userId, args: stored, sentAt: 'x' }),
        )
      }
      // The fake server: a committed first send replays; otherwise it
      // writes now, at the page's epoch.
      actions.update.mockImplementation(
        async (_u: string, args: { p_expected_epoch?: number }) => {
          if (args.p_expected_epoch !== page.epoch) {
            return {
              status: 'rebased',
              epoch: page.epoch,
              currency: page.currency,
            }
          }
          return first === 'committed' && kind !== 'fresh'
            ? { status: 'saved', result: receipt(kind === 'legacy retry') }
            : { status: 'saved', result: written(page.epoch) }
        },
      )
      nav.search = `edit=${id(31)}`
      const { rerender } = render(
        <Page
          activity={[row]}
          splitTypes={ALL}
          currency={page.currency}
          epoch={page.epoch}
          rebases={page.rebases}
        />,
      )
      if (kind === 'fresh') {
        // A first send whose answer was lost, then the same request again.
        actions.update.mockResolvedValueOnce({ status: 'unknown' })
        await user.type(within(sheet()).getByLabelText('Description'), '!')
        await user.click(
          within(sheet()).getByRole('button', { name: 'Save changes' }),
        )
        await screen.findByText(/couldn't confirm the save/)
        if (first === 'committed') {
          actions.update.mockResolvedValueOnce({
            status: 'saved',
            result: receipt(false),
          })
        }
      }
      if (rebased) {
        const notice = await screen.findByRole('group', {
          name: 'Currency changed',
        })
        await user.click(
          within(notice).getByRole('button', { name: 'Continue editing' }),
        )
      }
      await user.click(
        within(sheet()).getByRole('button', {
          name: /^(Save changes|Try again)$/,
        }),
      )
      // Always against the epoch reviewed now, legacy requests included.
      expect(lastArgs()).toMatchObject({
        p_request_id: kind === 'fresh' ? expect.any(String) : id(81),
        p_expected_epoch: page.epoch,
      })
      // A receipt from another day (or of unknown day) names no
      // conversion, and its row isn't rebuilt from it.
      const foreignDay = first === 'committed' && rebased
      await waitFor(() =>
        expect(
          document.querySelector('p.sr-only[aria-live="polite"][aria-atomic]'),
        ).toHaveTextContent(
          foreignDay
            ? /^Saved changes to Izakaya!, ¥3,000\.$/
            : rebased
              ? 'Saved changes to Izakaya!, ¥3,000 (≈ £10.50).'
              : 'Saved changes to Izakaya!, ¥3,000 (≈ $21.00).',
        ),
      )
      nav.search = ''
      rerender(
        <Page
          activity={[row]}
          splitTypes={ALL}
          currency={page.currency}
          epoch={page.epoch}
          rebases={page.rebases}
        />,
      )
      if (foreignDay) {
        await openRow(user, 'Izakaya')
        expect(
          screen.getByRole('button', { name: 'Edit Izakaya' }),
        ).toBeDisabled()
      } else {
        await openRow(user, 'Izakaya!')
        expect(
          screen.getByRole('button', { name: 'Edit Izakaya!' }),
        ).toBeEnabled()
      }
    })
  })

  /*
   * #173 review: the group's currency changing under an open editor, ×
   * what the draft holds, × the split. Every case asserts the preview, the
   * optimistic balances (before and after the answer), the announcement
   * and the wire payload, against values worked out here by hand: the
   * rebases are USD→EUR at 0.9 and back at 1.2 (nonreciprocal: a round
   * trip composes 1.08, not 1).
   */
  describe('the group currency changing mid-edit (#173)', () => {
    type Change = 'none' | 'rebase' | 'round trip' | 'reciprocal trip'
    type Held =
      'group currency' | 'own foreign kept' | 'typed rate' | 'switched'
    type Ccy = 'USD' | 'EUR' | 'JPY' | 'GBP'
    const TARGET: Record<Change, { ccy: Ccy; epoch: number }> = {
      none: { ccy: 'USD', epoch: 0 },
      rebase: { ccy: 'EUR', epoch: 1 },
      'round trip': { ccy: 'USD', epoch: 2 },
      'reciprocal trip': { ccy: 'USD', epoch: 2 },
    }
    const REBASES: Record<Change, RebaseStep[]> = {
      none: [],
      rebase: [{ epoch: 1, from: 'USD', to: 'EUR', rate: '0.9' }],
      'round trip': [
        { epoch: 2, from: 'EUR', to: 'USD', rate: '1.2' },
        { epoch: 1, from: 'USD', to: 'EUR', rate: '0.9' },
      ],
      // Exactly reciprocal: the product is 1, the epoch still moved.
      'reciprocal trip': [
        { epoch: 2, from: 'EUR', to: 'USD', rate: '1.25' },
        { epoch: 1, from: 'USD', to: 'EUR', rate: '0.8' },
      ],
    }
    // The composed rate since epoch 0, as num/den.
    const ONWARD: Record<Change, [bigint, bigint]> = {
      none: [1n, 1n],
      rebase: [9n, 10n],
      'round trip': [27n, 25n],
      'reciprocal trip': [1n, 1n],
    }
    const MARKET: Record<string, string> = {
      'GBP>USD': '1.25',
      'GBP>EUR': '1.15',
      'JPY>USD': '0.0068',
      'JPY>EUR': '0.0062',
    }
    const DIGITS: Record<Ccy, number> = { USD: 2, EUR: 2, GBP: 2, JPY: 0 }
    const fmt = (minor: bigint, c: Ccy) =>
      new Intl.NumberFormat('en-US', { style: 'currency', currency: c }).format(
        Number(minor) / 10 ** DIGITS[c],
      )
    /** minor × a decimal rate, exact here by construction. */
    const times = (minor: bigint, rate: string, from: Ccy, to: Ccy) => {
      const [i, d = ''] = rate.split('.')
      const num = minor * BigInt(i + d) * 10n ** BigInt(DIGITS[to])
      const den = 10n ** BigInt(d.length + DIGITS[from])
      expect(num % den).toBe(0n)
      return num / den
    }
    const split = (total: bigint, w: readonly bigint[]) => {
      const sum = w.reduce((a, b) => a + b)
      return w.map((x) => {
        expect((total * x) % sum).toBe(0n)
        return (total * x) / sum
      })
    }

    function scenario(change: Change, held: Held, type: 'equal' | 'exact') {
      const target = TARGET[change]
      const usd = held === 'group currency'
      const own: Ccy = usd ? 'USD' : held === 'switched' ? 'GBP' : 'JPY'
      const amount = usd ? 2000n : held === 'switched' ? 300000n : 3000n
      const weights = type === 'equal' ? [1n, 1n] : usd ? [1n, 3n] : [1n, 2n]
      // The row as opened: USD $20.00, or ¥3,000 at 0.007 = $21.00, epoch 0.
      const opened = usd ? 2000n : 2100n
      const [on, od] = ONWARD[change]
      // After the rebase, the snapshot composes it (USD in a USD group:
      // identity, whatever the epoch).
      const now = usd && target.ccy === 'USD' ? opened : (opened * on) / od
      // What the save does.
      const typed =
        held === 'typed rate'
          ? change === 'rebase'
            ? '0.006'
            : '0.008'
          : undefined
      let stored: { g: bigint; quote: Ccy; epoch: number }
      let g: bigint
      if (held === 'group currency' && target.ccy === 'USD') {
        g = amount
        stored = { g, quote: target.ccy, epoch: target.epoch }
      } else if (held === 'group currency' || held === 'own foreign kept') {
        // Unchanged currency, no typed rate: the saved rate and epoch kept.
        stored = { g: opened, quote: 'USD', epoch: 0 }
        g = (opened * on) / od
      } else {
        const rate = typed ?? MARKET[`GBP>${target.ccy}`]!
        g = times(amount, rate, own, target.ccy)
        stored = { g, quote: target.ccy, epoch: target.epoch }
      }
      const owed = split(g, weights)
      const storedOwed = split(stored.g, weights)
      const inputs =
        type === 'equal'
          ? undefined
          : usd
            ? ['5.00', '15.00']
            : ['1000', '2000']
      const wireValues =
        type === 'equal'
          ? undefined
          : usd
            ? ['500', '1500']
            : held === 'switched'
              ? ['100000', '200000']
              : ['1000', '2000']
      const row = (groupAmount: bigint, split: readonly bigint[]) =>
        expense(30, 'Dinner', ALEX, 0n, {
          currency: usd ? 'USD' : 'JPY',
          amount: usd ? 2000n : 3000n,
          groupAmount,
          fxRate: usd ? '1' : '0.007',
          fxQuote: 'USD',
          fxEpoch: 0,
          fx: { source: 'market', providerTs: null, staleAtSave: false },
          splitType: type,
          splits: [ALEX, BEN].map((memberId, i) => ({
            expenseId: id(30),
            memberId,
            share: split[i]!,
            owed: split[i]!,
            ...(inputs && { inputValue: inputs[i]! }),
          })),
        })
      const openedSplit = split(opened, weights)
      return {
        target,
        own,
        typed,
        before: row(opened, openedSplit),
        after: row(now, split(now, weights)),
        preview: own === target.ccy ? null : `≈ ${fmt(g, target.ccy)}`,
        balance: fmt(g - owed[0]!, target.ccy),
        announce:
          `Saved changes to Dinner!, ${fmt(amount, own)}` +
          (own === target.ccy ? '.' : ` (≈ ${fmt(g, target.ccy)}).`),
        wire: {
          p_currency: own,
          p_amount_minor: String(amount),
          p_split_type: type,
          ...(wireValues && { p_split_values: wireValues }),
          // Reviewed against today's epoch (#173).
          p_expected_epoch: target.epoch,
        },
        result: {
          expense_id: id(30),
          replayed: false,
          ledger_revision: '8',
          currency: own,
          amount_minor: String(amount),
          group_amount_minor: String(stored.g),
          fx_rate:
            own === target.ccy && stored.epoch === target.epoch
              ? '1'
              : held === 'group currency' || held === 'own foreign kept'
                ? usd
                  ? '1'
                  : '0.007'
                : (typed ?? MARKET[`GBP>${target.ccy}`]!),
          fx_source: typed ? 'manual' : 'market',
          fx_provider_ts: null,
          fx_stale_at_save: false,
          fx_quote_ccy: stored.quote,
          fx_epoch: stored.epoch,
          effective_group_amount_minor: String(g),
          group_currency: target.ccy,
          group_epoch: target.epoch,
          version: 3,
          shares: [ALEX, BEN].map((member_id, i) => ({
            member_id,
            share_minor: String(split(amount, weights)[i]),
            owed_minor: String(storedOwed[i]),
          })),
        },
      }
    }

    const CASES = (
      ['none', 'rebase', 'round trip', 'reciprocal trip'] as const
    ).flatMap((change) =>
      (
        [
          'group currency',
          'own foreign kept',
          'typed rate',
          'switched',
        ] as const
      ).flatMap((held) =>
        (['equal', 'exact'] as const).map((type) => ({ change, held, type })),
      ),
    )

    it.each(CASES)(
      '$change × $held × $type',
      async ({ change, held, type }) => {
        const user = userEvent.setup()
        const c = scenario(change, held, type)
        fx.mockImplementation(async (from: string, to: string) => {
          const rate = MARKET[`${from}>${to}`]
          return rate ? pair(rate) : { status: 'ok', pair: null }
        })
        let resolve!: (v: unknown) => void
        actions.update.mockReturnValue(new Promise((r) => (resolve = r)))
        nav.search = `edit=${c.before.id}`
        const { rerender } = render(
          <Page activity={[c.before]} splitTypes={ALL} revision="5" />,
        )
        await user.type(within(sheet()).getByLabelText('Description'), '!')
        const typeRate = async (rate: string) => {
          let shown = true
          try {
            expect(rateInput()).toBeVisible()
          } catch {
            shown = false
          }
          if (!shown) {
            await user.click(
              within(sheet()).getByRole('button', { name: 'Edit rate' }),
            )
          }
          await user.clear(rateInput())
          await user.type(rateInput(), rate)
        }
        if (held === 'typed rate') await typeRate('0.008')
        if (held === 'switched') await user.selectOptions(currency(), 'GBP')
        if (change !== 'none') {
          rerender(
            <Page
              activity={[c.after]}
              splitTypes={ALL}
              revision="6"
              currency={c.target.ccy}
              epoch={c.target.epoch}
              rebases={REBASES[change]}
            />,
          )
          const notice = await screen.findByRole('group', {
            name: 'Currency changed',
          })
          expect(notice).toHaveTextContent(
            `The group’s currency changed to ${c.target.ccy} while you were editing.`,
          )
          // Not saved before the review.
          await user.click(
            within(sheet()).getByRole('button', { name: 'Save changes' }),
          )
          expect(actions.update).not.toHaveBeenCalled()
          expect(notice).toHaveFocus()
          await user.click(
            within(notice).getByRole('button', { name: 'Continue editing' }),
          )
          expect(
            screen.queryByRole('group', { name: 'Currency changed' }),
          ).toBeNull()
          if (held === 'typed rate' && change === 'rebase') {
            // The USD rate is never reused against EUR.
            expect(rateInput()).toHaveValue('')
            await typeRate('0.006')
          }
        }
        if (c.preview) {
          await waitFor(() => expect(sheet()).toHaveTextContent(c.preview!))
        } else {
          expect(sheet()).not.toHaveTextContent('≈')
        }
        // A kept rate from an earlier epoch says it's converted onward,
        // even when the codes match and the rates multiply to 1.
        const keptOnward =
          change !== 'none' &&
          (held === 'own foreign kept' ||
            (held === 'group currency' && c.target.ccy !== 'USD'))
        if (keptOnward) {
          expect(sheet()).toHaveTextContent(
            `converted to ${c.target.ccy} after a currency change`,
          )
        } else {
          expect(sheet()).not.toHaveTextContent('after a currency change')
        }
        await user.click(
          within(sheet()).getByRole('button', { name: 'Save changes' }),
        )
        expect(actions.update).toHaveBeenCalledTimes(1)
        expect(lastArgs()).toMatchObject(c.wire)
        if (c.typed) expect(lastArgs().p_manual_rate).toBe(c.typed)
        else expect(lastArgs()).not.toHaveProperty('p_manual_rate')
        expect(yourBalance()).toHaveTextContent(c.balance)
        await act(async () => resolve({ status: 'saved', result: c.result }))
        await waitFor(() =>
          expect(
            document.querySelector(
              'p.sr-only[aria-live="polite"][aria-atomic]',
            ),
          ).toHaveTextContent(c.announce),
        )
        // The answer's row, not the preview's: the same balances.
        expect(yourBalance()).toHaveTextContent(c.balance)
      },
    )
  })
})

describe('a list with only some pages loaded (#166)', () => {
  it('a delete stays hidden until the LIST has it, not just the balances', async () => {
    const user = userEvent.setup()
    actions.deleteExpense.mockResolvedValue({
      status: 'deleted',
      result: { expense_id: dinner.id, replayed: false, ledger_revision: '6' },
    })
    const { rerender } = render(<Page activity={snapshot} />)
    const before = yourBalance().textContent
    await openRow(user, 'Dinner')
    await user.click(screen.getByRole('button', { name: 'Delete Dinner' }))
    await user.click(screen.getByRole('button', { name: 'Delete expense' }))
    // Acknowledged: the delete now waits for revision 6.
    await waitFor(() =>
      expect(screen.getByText(/^Deleted Dinner/)).toBeInTheDocument(),
    )
    const optimistic = yourBalance().textContent
    expect(optimistic).not.toBe(before)
    const after = snapshot.filter((item) => item !== dinner)
    // The page is at 6; the loaded rows are still being read again (5).
    rerender(
      <Page
        activity={snapshot}
        ledgerActivity={after}
        revision="6"
        listRevision="5"
      />,
    )
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
    // The balances are the page's: the delete counted once, not twice.
    expect(yourBalance().textContent).toBe(optimistic)
    rerender(<Page activity={after} revision="6" listRevision="6" />)
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
    expect(yourBalance().textContent).toBe(optimistic)
  })

  it('an ?edit= link to an expense the list has not loaded opens its editor', async () => {
    nav.search = `edit=${dinner.id}`
    render(
      <Page
        activity={[payback, taxi]}
        ledgerActivity={snapshot}
        pinned={dinner}
      />,
    )
    const sheet = screen.getByRole('dialog', { name: 'Edit expense' })
    expect(within(sheet).getByLabelText('Amount', { exact: true })).toHaveValue(
      '30.00',
    )
    // It isn't added to the list.
    expect(within(activityList()).queryByText('Dinner')).toBeNull()
  })
})
