import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { EntryContext, SaveOutcome } from '@/lib/expenses/types'
import { ExpenseEntryProvider } from './entry-provider'
import { PendingExpenses, SaveNotice } from './entry-status'
import { AddExpenseButton, ExpenseSheet } from './expense-sheet'
import { GroupExpenseEntry, localToday } from './group-entry'
import { SettleProvider } from '../settle/settle-provider'
import { RecordPaymentButton, SettleSheet } from '../settle/settle-sheet'

const nav = vi.hoisted(() => ({
  search: 'add=expense',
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
const action = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<SaveOutcome>>(),
)
vi.mock('@/app/groups/[id]/settle-actions', () => ({
  recordSettlementAction: vi.fn(),
}))
vi.mock('@/app/groups/[id]/expense-actions', () => ({
  saveExpenseAction: (...a: unknown[]) => action(...a),
}))

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ALEX = id(1)
const BEN = id(2)
const CARA = id(3)
const ctx: EntryContext = {
  userId: id(900),
  groupId: id(800),
  currency: 'USD',
  meId: ALEX,
  today: '2026-12-15',
  members: [
    { id: ALEX, name: 'Alex', order: 0, active: true },
    { id: BEN, name: 'Ben', order: 1, active: true },
    { id: CARA, name: 'Cara', order: 2, active: true },
  ],
  categories: [
    { id: id(101), name: 'Food & Drink' },
    { id: id(100), name: 'Other' },
  ],
}
const saved = (expenseId = id(50)): SaveOutcome => ({
  status: 'saved',
  result: {
    expense_id: expenseId,
    replayed: false,
    ledger_revision: '1',
    currency: 'USD',
    amount_minor: '10000',
    group_amount_minor: '10000',
    shares: [
      { member_id: ALEX, share_minor: '3334', owed_minor: '3334' },
      { member_id: BEN, share_minor: '3333', owed_minor: '3333' },
      { member_id: CARA, share_minor: '3333', owed_minor: '3333' },
    ],
  },
})

function Page({
  known = [] as string[],
  context = ctx,
  revision = '0',
}: {
  known?: string[]
  context?: EntryContext
  revision?: string
}) {
  return (
    <ExpenseEntryProvider
      ctx={context}
      knownExpenseIds={known}
      ledgerRevision={revision}
    >
      <AddExpenseButton />
      <SaveNotice />
      <PendingExpenses />
      <ExpenseSheet />
    </ExpenseEntryProvider>
  )
}

const amount = () => screen.getByLabelText('Amount')
const description = () => screen.getByLabelText('Description')
const save = () =>
  screen.getByRole('button', { name: /save expense|try again/i })

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  a = '100',
  d = 'Dinner',
) {
  await user.clear(amount())
  await user.type(amount(), a)
  await user.clear(description())
  await user.type(description(), d)
}

beforeEach(() => {
  nav.search = 'add=expense'
  nav.push.mockReset()
  nav.replace.mockReset()
  nav.refresh.mockReset()
  action.mockReset()
  localStorage.clear()
})

describe('add expense', () => {
  it('opens from the URL with focus on the amount and sensible defaults', () => {
    render(<Page />)
    expect(
      screen.getByRole('dialog', { name: 'Add an expense' }),
    ).toBeInTheDocument()
    expect(amount()).toHaveFocus()
    expect(
      screen.getByText(/Alex paid, split equally, 3 of 3/),
    ).toBeInTheDocument()
  })

  it('is closed without the URL param; the button opens it by push', async () => {
    nav.search = 'tab=balances'
    const user = userEvent.setup()
    render(<Page />)
    expect(screen.queryByRole('dialog', { name: 'Add an expense' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Add expense' }))
    expect(nav.push).toHaveBeenCalledWith(
      '/groups/g1?tab=balances&add=expense',
      { scroll: false },
    )
  })

  it('Esc closes by replace, keeping other params', async () => {
    nav.search = 'tab=balances&add=expense'
    const user = userEvent.setup()
    render(<Page />)
    await user.keyboard('{Escape}')
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1?tab=balances', {
      scroll: false,
    })
  })

  it('the participant count is announced and describes the group (spec 59)', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(screen.getByText(/Alex paid, split equally, 3 of 3/))
    const group = screen.getByRole('group', { name: 'Split equally between' })
    expect(group).toHaveAccessibleDescription('3 of 3 selected')
    const count = within(group).getByText('3 of 3 selected')
    expect(count).toHaveAttribute('aria-live', 'polite')
    await user.click(within(group).getByRole('checkbox', { name: 'Ben' }))
    expect(group).toHaveAccessibleDescription('2 of 3 selected')
  })

  it('payer and participant chips show avatars; names stay the accessible names (spec 59, #89)', async () => {
    const user = userEvent.setup()
    const withAvatars: EntryContext = {
      ...ctx,
      members: [
        { ...ctx.members[0], avatar: { name: 'Alex', color: '#1A2B6D' } },
        { ...ctx.members[1], avatar: { name: 'Ben', color: '#FFD84D' } },
        {
          ...ctx.members[2],
          name: 'Cara Diaz (deleted account)',
          accountDeleted: true,
          avatar: { name: 'Cara Diaz', color: '#2E7D32' },
        },
      ],
    }
    render(<Page context={withAvatars} />)
    await user.click(screen.getByText(/Alex paid, split equally/))
    const payer = screen.getByRole('group', { name: 'Paid by' })
    const split = screen.getByRole('group', { name: 'Split equally between' })
    for (const group of [payer, split]) {
      const role = group === payer ? 'radio' : 'checkbox'
      // The avatar is aria-hidden: the names are unchanged.
      for (const name of ['Alex', 'Ben', 'Cara Diaz (deleted account)']) {
        expect(within(group).getByRole(role, { name })).toBeInTheDocument()
      }
      const avatars = [...group.querySelectorAll('[aria-hidden="true"]')]
      // Initials from the plain name, never the deleted-account mark.
      expect(avatars.map((a) => a.textContent)).toEqual(['A', 'B', 'CD'])
      // Black or white initials, whichever contrasts more (avatarTextColor).
      expect(avatars.map((a) => (a as HTMLElement).style.color)).toEqual([
        'rgb(255, 255, 255)',
        'rgb(0, 0, 0)',
        'rgb(255, 255, 255)',
      ])
    }
    // The count announcement is unchanged.
    expect(split).toHaveAccessibleDescription('2 of 3 selected')
  })

  it('previews each share with the leftover cent to the payer', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.type(amount(), '100')
    const preview = screen.getByRole('region', { name: 'Split preview' })
    expect(
      within(preview).getByText('Alex (paid)').nextSibling,
    ).toHaveTextContent('$33.34')
    expect(within(preview).getAllByText('$33.33')).toHaveLength(2)
  })

  it('a failed check focuses the first problem, opening Details for it', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(save())
    expect(amount()).toHaveFocus()
    expect(amount()).toHaveAccessibleDescription('Enter an amount.')

    await fill(user)
    const details = screen.getByText(/split equally/).closest('details')!
    expect(details.open).toBe(false)
    // Untick everyone: the error is inside the collapsed Details.
    details.open = true
    for (const name of ['Alex', 'Ben', 'Cara']) {
      await user.click(within(details).getAllByRole('checkbox', { name })[0]!)
    }
    details.open = false
    await user.click(save())
    await waitFor(() => expect(details.open).toBe(true))
    expect(screen.getAllByRole('checkbox')[0]).toHaveFocus()
    expect(
      screen.getByText('Pick at least one person to split with.'),
    ).toBeInTheDocument()
    expect(action).not.toHaveBeenCalled()
    // The request is spent: closing and reopening Details doesn't steal
    // focus back to that field.
    await user.click(description())
    details.open = false
    await waitFor(() => expect(details.open).toBe(false))
    details.open = true
    await waitFor(() => expect(details.open).toBe(true))
    expect(description()).toHaveFocus()
  })

  it('saves once, closes, announces and reconciles the pending row by id', async () => {
    let resolve!: (o: SaveOutcome) => void
    action.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await fill(user)
    await user.click(save())
    await user.click(screen.getByRole('button', { name: 'Saving…' }))
    expect(action).toHaveBeenCalledTimes(1)
    const [userId, args] = action.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(userId).toBe(ctx.userId)
    expect(args).toMatchObject({
      p_amount_minor: '10000',
      p_description: 'Dinner',
    })
    expect(
      screen.getByText('Saving…', { selector: 'span' }),
    ).toBeInTheDocument()
    // Frozen while saving: nothing typed now can be lost by the reset.
    expect(amount()).toHaveAttribute('readonly')
    await user.type(description(), ' out')
    expect(description()).toHaveValue('Dinner')
    expect(
      screen.getByRole('button', { name: 'Close the add expense form' }),
    ).toBeEnabled()

    await act(async () => resolve(saved()))
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
    expect(
      screen.getByText('Saved Dinner, $100.00.', {
        selector: 'p:not(.sr-only)',
      }),
    ).toBeInTheDocument()
    expect(
      document.querySelector('[aria-live="polite"].sr-only'),
    ).toHaveTextContent('Saved Dinner, $100.00.')
    // Still listed until the server's data has it, then gone (no dup).
    expect(
      screen.getByRole('list', { name: 'Expenses being saved' }),
    ).toBeInTheDocument()
    rerender(<Page known={[id(50)]} />)
    expect(
      screen.queryByRole('list', { name: 'Expenses being saved' }),
    ).toBeNull()
    expect(localStorage.length).toBe(1) // only the last category
    // Removed for good: the expense leaving the list doesn't bring it back.
    rerender(<Page known={[]} />)
    expect(
      screen.queryByRole('list', { name: 'Expenses being saved' }),
    ).toBeNull()
  })

  it('an answer landing after the data that has it never lists the row', async () => {
    let resolve!: (o: SaveOutcome) => void
    action.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await fill(user)
    await user.click(save())
    // The refresh (from the action's revalidate) beats the answer.
    rerender(<Page known={[id(50)]} revision="1" />)
    await act(async () => resolve(saved()))
    const list = () =>
      screen.queryByRole('list', { name: 'Expenses being saved' })
    expect(list()).toBeNull()
    // Pruned from state, not just hidden: a later delete can't revive it.
    rerender(<Page known={[]} revision="0" />)
    expect(list()).toBeNull()
  })

  it('a replay of an expense deleted since is retired by the revision', async () => {
    const replay = saved()
    if (replay.status === 'saved') replay.result.replayed = true
    action.mockResolvedValue(replay)
    const user = userEvent.setup()
    // The snapshot is already past the original save (revision 1), and
    // the expense isn't listed: it was deleted.
    render(<Page known={[]} revision="3" />)
    await fill(user)
    await user.click(save())
    const removed =
      'Your earlier save of Dinner went through, but the expense has since been removed.'
    await screen.findByText(removed, { selector: 'p:not(.sr-only)' })
    expect(
      document.querySelector('[aria-live="polite"].sr-only'),
    ).toHaveTextContent(removed)
    expect(screen.queryByText(/^Saved Dinner/)).toBeNull()
    expect(
      screen.queryByRole('list', { name: 'Expenses being saved' }),
    ).toBeNull()
  })

  it('an untouched split drops members whose accounts were deleted since (#28)', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.click(screen.getByText(/split equally/))
    const box = (name: string) => screen.getByRole('checkbox', { name })
    expect(box('Ben')).toBeChecked()
    const gone = {
      ...ctx,
      members: ctx.members.map((m) =>
        m.id === ALEX ? m : { ...m, accountDeleted: true },
      ),
    }
    rerender(<Page context={gone} />)
    expect(box('Alex')).toBeChecked()
    expect(box('Ben')).not.toBeChecked()
    expect(box('Cara')).not.toBeChecked()
    // Still choosable; a pick then sticks through the next refresh.
    await user.click(box('Ben'))
    rerender(<Page context={{ ...gone }} />)
    expect(box('Ben')).toBeChecked()
  })

  it('a split the user changed keeps their picks when an account is deleted (#28)', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.click(screen.getByText(/split equally/))
    await user.click(screen.getByRole('checkbox', { name: 'Cara' }))
    rerender(
      <Page
        context={{
          ...ctx,
          members: ctx.members.map((m) =>
            m.id === BEN ? { ...m, accountDeleted: true } : m,
          ),
        }}
      />,
    )
    expect(screen.getByRole('checkbox', { name: 'Ben' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Cara' })).not.toBeChecked()
  })

  it("an untouched date follows today's move to the browser's date", async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    const date = () => screen.getByLabelText('Date')
    expect(date()).toHaveValue('2026-12-15')
    rerender(<Page context={{ ...ctx, today: '2026-12-16' }} />)
    expect(date()).toHaveValue('2026-12-16')
    // A date the user picked stays.
    await user.click(screen.getByText(/split equally/))
    await user.clear(date())
    await user.type(date(), '2026-12-01')
    rerender(<Page context={{ ...ctx, today: '2026-12-17' }} />)
    expect(date()).toHaveValue('2026-12-01')
  })

  it('a restored save keeps its own date when today moves', async () => {
    action.mockResolvedValueOnce({ status: 'unknown' })
    const user = userEvent.setup()
    const first = render(<Page />)
    await fill(user, '42', 'Taxi')
    await user.click(save())
    await screen.findByText(/couldn't confirm the save/)
    first.unmount()

    // Restored: its date is the stored payload's, even though it equals
    // the (server's) today, and it must not follow a new today.
    const { rerender } = render(<Page />)
    expect(await screen.findByDisplayValue('Taxi')).toBeInTheDocument()
    rerender(<Page context={{ ...ctx, today: '2026-12-16' }} />)
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-15')

    // After it saves, the fresh draft's default date follows today again.
    action.mockResolvedValueOnce(saved())
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText(/Saved Taxi/, { selector: 'p:not(.sr-only)' })
    rerender(<Page context={{ ...ctx, today: '2026-12-17' }} />)
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-17')
  })

  it('a save in flight across midnight resets the next draft to the new day (#65)', async () => {
    let resolve!: (v: SaveOutcome) => void
    action.mockReturnValueOnce(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await fill(user)
    await user.click(save())
    // Midnight passes while the save is in flight.
    rerender(<Page context={{ ...ctx, today: '2026-12-16' }} />)
    await act(async () => resolve(saved()))
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-16')
    expect(screen.getByLabelText('Date')).toHaveAttribute('max', '2026-12-16')
  })

  it('an unconfirmed save keeps its date overnight; Try again resends it', async () => {
    action.mockResolvedValueOnce({ status: 'unknown' })
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await fill(user)
    await user.click(save())
    await screen.findByText(/couldn't confirm the save/)
    const [, first] = action.mock.calls[0] as [
      string,
      { p_occurred_on: string },
    ]
    // Midnight passes with the page still open (no remount).
    rerender(<Page context={{ ...ctx, today: '2026-12-16' }} />)
    expect(screen.getByLabelText('Date')).toHaveValue(first.p_occurred_on)
    action.mockResolvedValueOnce(saved())
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(action.mock.calls[1]![1]).toEqual(first)
  })

  it('the date is checked again on open and when the tab returns', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 15, 23, 59))
      render(
        <GroupExpenseEntry ctx={ctx} knownExpenseIds={[]} ledgerRevision="0">
          <ExpenseSheet />
        </GroupExpenseEntry>,
      )
      const date = () => screen.getByLabelText('Date')
      expect(date()).toHaveValue('2026-12-15')
      // Midnight passes with the page in the background.
      vi.setSystemTime(new Date(2026, 11, 16, 0, 1))
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(date()).toHaveValue('2026-12-16')
      expect(date()).toHaveAttribute('max', '2026-12-16')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the covered mobile Add button is inert while the form is open', () => {
    render(
      <ExpenseEntryProvider ctx={ctx} knownExpenseIds={[]} ledgerRevision="0">
        <AddExpenseButton id="m" inertWhileOpen />
        <ExpenseSheet />
      </ExpenseEntryProvider>,
    )
    expect(document.getElementById('m')).toHaveAttribute('inert')
  })

  it('the covered mobile Add button is inert under the settle sheet too, and only while a sheet is open', () => {
    const settleCtx = {
      userId: ctx.userId,
      groupId: ctx.groupId,
      currency: ctx.currency,
      meId: ALEX,
      today: ctx.today,
      members: ctx.members.map((m, i) => ({
        id: m.id,
        name: m.name,
        order: m.order,
        removed: false,
        net: [-100n, 100n, 0n][i],
      })),
    }
    const page = () => (
      <SettleProvider
        ctx={settleCtx}
        knownSettlementIds={[]}
        ledgerRevision="0"
      >
        <ExpenseEntryProvider ctx={ctx} knownExpenseIds={[]} ledgerRevision="0">
          <AddExpenseButton id="m" inertWhileOpen />
          <ExpenseSheet />
          <SettleSheet />
        </ExpenseEntryProvider>
      </SettleProvider>
    )
    nav.search = 'add=settlement'
    const { rerender } = render(page())
    expect(
      screen.getByRole('dialog', { name: 'Record a payment' }),
    ).toBeVisible()
    expect(document.getElementById('m')).toHaveAttribute('inert')
    nav.search = ''
    rerender(page())
    expect(document.getElementById('m')).not.toHaveAttribute('inert')
  })

  describe('a close that lands with another sheet opening (#147)', () => {
    const settleCtx = {
      userId: ctx.userId,
      groupId: ctx.groupId,
      currency: ctx.currency,
      meId: ALEX,
      today: ctx.today,
      members: ctx.members.map((m, i) => ({
        id: m.id,
        name: m.name,
        order: m.order,
        removed: false,
        net: [-100n, 100n, 0n][i],
      })),
    }
    const page = () => (
      <SettleProvider
        ctx={settleCtx}
        knownSettlementIds={[]}
        ledgerRevision="0"
      >
        <ExpenseEntryProvider ctx={ctx} knownExpenseIds={[]} ledgerRevision="0">
          <AddExpenseButton />
          <RecordPaymentButton />
          <ExpenseSheet />
          <SettleSheet />
        </ExpenseEntryProvider>
      </SettleProvider>
    )

    it('closing Add leaves focus in the Record a payment sheet', async () => {
      const user = userEvent.setup()
      nav.search = 'add=expense'
      const { rerender } = render(page())
      await user.click(
        screen.getByRole('button', { name: 'Close the add expense form' }),
      )
      expect(nav.replace).toHaveBeenCalled()
      // The close and the Record a payment click land in one commit.
      nav.search = 'add=settlement'
      rerender(page())
      const sheet = screen.getByRole('dialog', { name: 'Record a payment' })
      expect(sheet.contains(document.activeElement)).toBe(true)
    })

    it('closing Record a payment leaves focus in the Add sheet', async () => {
      const user = userEvent.setup()
      nav.search = 'add=settlement'
      const { rerender } = render(page())
      await user.click(
        within(
          screen.getByRole('dialog', { name: 'Record a payment' }),
        ).getByRole('button', { name: /^Close/ }),
      )
      expect(nav.replace).toHaveBeenCalled()
      nav.search = 'add=expense'
      rerender(page())
      const sheet = screen.getByRole('dialog', { name: 'Add an expense' })
      expect(sheet.contains(document.activeElement)).toBe(true)
    })

    it('with no other sheet open, closing still returns focus', async () => {
      const user = userEvent.setup()
      nav.search = 'add=expense'
      const { rerender } = render(page())
      await user.click(
        screen.getByRole('button', { name: 'Close the add expense form' }),
      )
      nav.search = ''
      rerender(page())
      expect(screen.getByRole('button', { name: 'Add expense' })).toHaveFocus()
    })
  })

  it('localToday is the local calendar date', () => {
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })

  it('another group starts fresh; a late answer for the old one stays put', async () => {
    let resolve!: (o: SaveOutcome) => void
    action.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await fill(user)
    await user.click(save())
    const other = { ...ctx, groupId: id(801) }
    rerender(<Page context={other} />)
    expect(amount()).toHaveValue('')
    expect(
      screen.queryByRole('list', { name: 'Expenses being saved' }),
    ).toBeNull()
    expect(save()).toHaveTextContent('Save expense')

    await act(async () => resolve(saved()))
    expect(nav.replace).not.toHaveBeenCalled()
    expect(screen.queryByText(/Saved Dinner/)).toBeNull()
    // The old group's request still settled its own record.
    expect(
      Object.keys(localStorage).filter((k) => k.includes(':unconfirmed:')),
    ).toEqual([])
  })

  it('shows where the saved shares differ from the preview', async () => {
    const outcome = saved()
    if (outcome.status === 'saved') {
      outcome.result.shares[0]!.share_minor = '3333'
      outcome.result.shares[1]!.share_minor = '3334'
    }
    action.mockResolvedValue(outcome)
    const user = userEvent.setup()
    render(<Page />)
    await fill(user)
    await user.click(save())
    expect(
      await screen.findByText('The saved shares differ from the preview:'),
    ).toBeInTheDocument()
    expect(screen.getByText('Alex: $33.34 → $33.33')).toBeInTheDocument()
  })

  describe('no answer (unknown)', () => {
    it('keeps the draft, remembers the request, retries it unchanged', async () => {
      action.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const user = userEvent.setup()
      render(<Page />)
      await fill(user)
      await user.click(save())
      expect(
        await screen.findByText(/couldn't confirm the save/),
      ).toBeInTheDocument()
      expect(amount()).toHaveValue('100')
      expect(screen.getByText('Not confirmed')).toBeInTheDocument()
      const first = (
        action.mock.calls[0] as [string, { p_request_id: string }]
      )[1]
      const stored = `expense-splitter:unconfirmed:${ctx.userId}:${ctx.groupId}:${first.p_request_id}`
      expect(localStorage.getItem(stored)).toContain(first.p_request_id)

      action.mockResolvedValueOnce(saved())
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      const second = (
        action.mock.calls[1] as [string, { p_request_id: string }]
      )[1]
      expect(second).toEqual(first)
      await screen.findByText('Saved Dinner, $100.00.', {
        selector: 'p:not(.sr-only)',
      })
      expect(localStorage.getItem(stored)).toBeNull()
    })

    it('asks before saving a changed draft under a new id', async () => {
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      render(<Page />)
      await fill(user)
      await user.click(save())
      await screen.findByText(/couldn't confirm the save/)
      await user.type(amount(), '5')
      await user.click(save())
      expect(screen.getByText(/could add it twice/)).toBeInTheDocument()
      expect(action).toHaveBeenCalledTimes(1)
      // Focus moves to the prompt, and it is announced.
      expect(
        screen.getByRole('group', { name: 'Unconfirmed save' }),
      ).toHaveFocus()
      expect(
        document.querySelector('[aria-live="polite"].sr-only'),
      ).toHaveTextContent(/confirm before saving as a new expense/)
      await user.click(screen.getByRole('button', { name: 'Keep editing' }))
      expect(save()).toHaveFocus()
      await user.click(save())

      action.mockResolvedValueOnce(saved(id(51)))
      await user.click(
        screen.getByRole('button', { name: 'Save as a new expense' }),
      )
      const [, a1] = action.mock.calls[0] as [string, { p_request_id: string }]
      const [, a2] = action.mock.calls[1] as [
        string,
        { p_request_id: string; p_amount_minor: string },
      ]
      expect(a2.p_request_id).not.toBe(a1.p_request_id)
      expect(a2.p_amount_minor).toBe('100500')
      // The earlier request is retired: no record, no row left pending.
      expect(
        localStorage.getItem(
          `expense-splitter:unconfirmed:${ctx.userId}:${ctx.groupId}:${a1.p_request_id}`,
        ),
      ).toBeNull()
      expect(screen.queryByText('Not confirmed')).toBeNull()
    })

    it('an edit closes the confirmation; reverting retries the same request', async () => {
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      render(<Page />)
      await fill(user)
      await user.click(save())
      await screen.findByText(/couldn't confirm the save/)
      await user.type(amount(), '5')
      await user.click(save())
      expect(screen.getByText(/could add it twice/)).toBeInTheDocument()
      // The prompt was about that draft: any edit takes it away.
      await user.type(amount(), '{Backspace}')
      expect(screen.queryByText(/could add it twice/)).toBeNull()
      // Back to the original payload: Save is a retry, no prompt.
      action.mockResolvedValueOnce(saved())
      await user.click(save())
      const [, a1] = action.mock.calls[0] as [string, unknown]
      const [, a2] = action.mock.calls[1] as [string, unknown]
      expect(a2).toEqual(a1)
    })

    it('a retry refused before the RPC keeps the request', async () => {
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      render(<Page />)
      await fill(user)
      await user.click(save())
      await screen.findByText(/couldn't confirm the save/)
      const [, first] = action.mock.calls[0] as [
        string,
        { p_request_id: string },
      ]
      action.mockResolvedValueOnce({
        status: 'rejected',
        code: 'SESSION_CHANGED',
        message: 'You signed in as someone else in another tab.',
      })
      await user.click(save())
      expect(
        await screen.findByText(/earlier save is still unconfirmed \(/),
      ).toBeInTheDocument()
      expect(
        document.querySelector('[aria-live="polite"].sr-only'),
      ).toHaveTextContent(
        /^The retry failed\..*The earlier save is still unconfirmed\.$/,
      )
      expect(screen.getByText('Not confirmed')).toBeInTheDocument()
      expect(
        localStorage.getItem(
          `expense-splitter:unconfirmed:${ctx.userId}:${ctx.groupId}:${first.p_request_id}`,
        ),
      ).not.toBeNull()
      // The next try is still the same request.
      action.mockResolvedValueOnce(saved())
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      expect(action.mock.calls[2]![1]).toEqual(first)
    })

    it('retries a restored save as stored, even if the group changed since', async () => {
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      const { unmount } = render(<Page />)
      await fill(user)
      await user.click(save())
      await screen.findByText(/couldn't confirm the save/)
      const [, first] = action.mock.calls[0] as [string, unknown]
      unmount()

      // Ben was removed meanwhile: the restored draft drops him, but the
      // retry is the original request (the server replays it first).
      const removed = {
        ...ctx,
        members: ctx.members.map((m) =>
          m.id === BEN ? { ...m, active: false } : m,
        ),
      }
      render(<Page context={removed} />)
      action.mockResolvedValueOnce(saved())
      await user.click(await screen.findByRole('button', { name: 'Try again' }))
      expect(screen.queryByText(/could add it twice/)).toBeNull()
      expect(action.mock.calls[1]![1]).toEqual(first)
      // No valid preview for the stored request: no comparison shown.
      await screen.findByText('Saved Dinner, $100.00.', {
        selector: 'p:not(.sr-only)',
      })
      expect(screen.queryByText(/differ from the preview/)).toBeNull()
    })

    it('a replay with a since-deleted category defaults the next draft to Other', async () => {
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      const { unmount } = render(<Page />)
      await fill(user)
      await user.click(screen.getByText(/split equally/))
      await user.selectOptions(screen.getByLabelText('Category'), id(101))
      await user.click(save())
      await screen.findByText(/couldn't confirm the save/)
      unmount()

      const noFood = {
        ...ctx,
        categories: ctx.categories.filter((c) => c.id !== id(101)),
      }
      render(<Page context={noFood} />)
      action.mockResolvedValueOnce(saved())
      await user.click(await screen.findByRole('button', { name: 'Try again' }))
      await screen.findByText('Saved Dinner, $100.00.', {
        selector: 'p:not(.sr-only)',
      })
      expect(
        localStorage.getItem(
          `expense-splitter:last-category:${ctx.userId}:${ctx.groupId}`,
        ),
      ).toBeNull()
      expect(screen.getByLabelText('Category')).toHaveValue(id(100))
    })

    it('restores an unconfirmed save after a reload, for the same user and group only', async () => {
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      const { unmount } = render(<Page />)
      await fill(user, '42', 'Taxi')
      await user.click(save())
      await screen.findByText(/couldn't confirm the save/)
      unmount()

      render(<Page />)
      expect(await screen.findByDisplayValue('42.00')).toBeInTheDocument()
      expect(screen.getByDisplayValue('Taxi')).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Try again' }),
      ).toBeInTheDocument()
    })
  })

  describe('refused (rejected)', () => {
    it('a stale member: message on the field, a refresh that keeps the draft', async () => {
      action.mockResolvedValue({
        status: 'rejected',
        code: 'PARTICIPANTS_INVALID',
        field: 'participantIds',
        message: 'Someone you picked is no longer in the group.',
        stale: true,
      })
      const user = userEvent.setup()
      render(<Page />)
      await fill(user)
      await user.click(save())
      expect(
        await screen.findAllByText(
          'Someone you picked is no longer in the group.',
        ),
      ).not.toHaveLength(0)
      expect(screen.getByText(/split equally/).closest('details')!.open).toBe(
        true,
      )
      await user.click(
        screen.getByRole('button', { name: /Refresh the group/ }),
      )
      expect(nav.refresh).toHaveBeenCalled()
      expect(amount()).toHaveValue('100')
      // A refusal wrote nothing: nothing is left unconfirmed.
      expect(screen.queryByText('Not confirmed')).toBeNull()
    })

    it('a session that changed in another tab is refused, not saved as them', async () => {
      action.mockResolvedValue({
        status: 'rejected',
        code: 'SESSION_CHANGED',
        message:
          'You signed in as someone else in another tab. Reload to continue as them.',
      })
      const user = userEvent.setup()
      render(<Page />)
      await fill(user)
      await user.click(save())
      expect(
        await screen.findAllByText(/signed in as someone else/),
      ).not.toHaveLength(0)
      expect(amount()).toHaveValue('100')
    })
  })
})
