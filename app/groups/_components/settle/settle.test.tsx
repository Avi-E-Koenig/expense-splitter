import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onLedgerChange } from '@/lib/guest/nudge'
import type { SettleContext, SettleOutcome } from '@/lib/settlements/types'
import { SettleProvider } from './settle-provider'
import {
  RecordPaymentButton,
  SettleRowButton,
  SettleSheet,
} from './settle-sheet'
import { PendingSettlements, SettleNotice } from './settle-status'
import { mockSideColumn, silencedLiveRegions } from '@/test/side-column'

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
const action = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<SettleOutcome>>(),
)
vi.mock('@/app/groups/[id]/settle-actions', () => ({
  recordSettlementAction: (...a: unknown[]) => action(...a),
}))

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ME = id(1)
const ALEX = id(2)
const SAM = id(3)
// You owe 45.00; Alex is owed 30.00, Sam 15.00.
const ctx: SettleContext = {
  userId: id(900),
  groupId: id(800),
  currency: 'USD',
  meId: ME,
  today: '2026-12-15',
  members: [
    { id: ME, name: 'Avi', order: 0, removed: false, net: -4500n },
    { id: ALEX, name: 'Alex', order: 1, removed: false, net: 3000n },
    { id: SAM, name: 'Sam', order: 2, removed: false, net: 1500n },
  ],
}

const recorded = (amount: string, remaining: string): SettleOutcome => ({
  status: 'saved',
  result: {
    settlement_id: id(60),
    replayed: false,
    ledger_revision: '5',
    currency: 'USD',
    amount_minor: amount,
    group_amount_minor: amount,
    from_member: ME,
    to_member: ALEX,
    from_net_minor: String(-4500 + Number(amount)),
    to_net_minor: String(3000 - Number(amount)),
    remaining_minor: remaining,
  },
})

function Page({
  context = ctx,
  known = [] as string[],
  revision = '4',
}: {
  context?: SettleContext
  known?: string[]
  revision?: string
}) {
  return (
    <SettleProvider
      ctx={context}
      knownSettlementIds={known}
      ledgerRevision={revision}
    >
      <RecordPaymentButton />
      {context.members.map((m) => (
        <SettleRowButton key={m.id} memberId={m.id} />
      ))}
      <SettleNotice />
      <PendingSettlements />
      <SettleSheet />
    </SettleProvider>
  )
}

const amount = () => screen.getByLabelText('Amount')
const submit = () =>
  screen.getByRole('button', { name: /^(record payment|try again)$/i })
const pair = (from: string, to: string) =>
  `add=settlement&settleFrom=${from}&settleTo=${to}`

beforeEach(() => {
  nav.search = ''
  nav.push.mockReset()
  nav.replace.mockReset()
  nav.refresh.mockReset()
  action.mockReset()
  localStorage.clear()
})

describe('settle up', () => {
  it('offers a shortcut per member you can settle with, opening that pair', async () => {
    const user = userEvent.setup()
    render(<Page />)
    expect(screen.getByRole('button', { name: 'Pay Alex' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Pay Sam' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Avi/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Pay Alex' }))
    expect(nav.push).toHaveBeenCalledWith(`/groups/g1?${pair(ME, ALEX)}`, {
      scroll: false,
    })
  })

  it('a shortcut and Close keep the active date and category filters (#14)', async () => {
    const filters = 'category=Food+%26+Drink&from=2024-03-01&to=2024-03-31'
    nav.search = filters
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.click(screen.getByRole('button', { name: 'Pay Alex' }))
    const opened = new URL(nav.push.mock.calls[0][0] as string, 'http://x')
    expect(opened.searchParams.get('category')).toBe('Food & Drink')
    expect(opened.searchParams.get('from')).toBe('2024-03-01')
    expect(opened.searchParams.get('to')).toBe('2024-03-31')
    expect(opened.searchParams.get('settleFrom')).toBe(ME)
    expect(opened.searchParams.get('settleTo')).toBe(ALEX)
    // The date filters are not mistaken for the pair.
    nav.search = opened.search.slice(1)
    rerender(<Page />)
    expect(amount()).toHaveValue('30.00')
    await user.keyboard('{Escape}')
    expect(nav.replace).toHaveBeenCalledWith(`/groups/g1?${filters}`, {
      scroll: false,
    })
  })

  it('opens with the pair, the cap prefilled and explained, focus on the amount', () => {
    nav.search = pair(ME, ALEX)
    render(<Page />)
    expect(amount()).toHaveValue('30.00')
    expect(amount()).toHaveFocus()
    expect(amount()).toHaveAccessibleDescription(
      'Up to $30.00. Less records a partial payment.',
    )
    expect(screen.getByLabelText('From (who paid)')).toHaveDisplayValue(
      'Avi (you): owe $45.00',
    )
    expect(screen.getByLabelText('To (who was paid)')).toHaveDisplayValue(
      'Alex: is owed $30.00',
    )
  })

  it('re-prefills for a new pair until the amount is typed', async () => {
    nav.search = pair(ME, ALEX)
    const user = userEvent.setup()
    render(<Page />)
    await user.selectOptions(screen.getByLabelText('To (who was paid)'), SAM)
    expect(amount()).toHaveValue('15.00')
    await user.clear(amount())
    await user.type(amount(), '5')
    await user.selectOptions(screen.getByLabelText('To (who was paid)'), ALEX)
    expect(amount()).toHaveValue('5')
  })

  it('explains the net cap and does not send', async () => {
    nav.search = pair(ME, ALEX)
    const user = userEvent.setup()
    render(<Page />)
    await user.clear(amount())
    await user.type(amount(), '30.01')
    await user.click(submit())
    expect(action).not.toHaveBeenCalled()
    expect(amount()).toHaveFocus()
    expect(amount()).toBeInvalid()
    expect(amount()).toHaveAccessibleDescription(
      'At most $30.00: what Alex is owed. Up to $30.00. Less records a partial payment.',
    )
  })

  it('records a partial payment, announces it with what is left, and closes', async () => {
    nav.search = pair(ME, ALEX)
    action.mockResolvedValue(recorded('1000', '2000'))
    const changes = vi.fn()
    const stop = onLedgerChange(ctx.userId, changes)
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.clear(amount())
    await user.type(amount(), '10')
    await user.click(submit())
    const args = action.mock.calls[0][1] as Record<string, unknown>
    expect(action.mock.calls[0][0]).toBe(ctx.userId)
    expect(args).toMatchObject({
      p_from_member: ME,
      p_to_member: ALEX,
      p_amount_minor: '1000',
      p_currency: 'USD',
      p_occurred_on: '2026-12-15',
      p_note: null,
    })
    const text =
      'Settlement recorded: you paid Alex $10.00. Up to $20.00 more can be settled between you and Alex.'
    await waitFor(() => expect(screen.getAllByText(text)).toHaveLength(2)) // the notice and the live region
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
    // Shown as pending until the refreshed snapshot has it.
    expect(
      screen.getByRole('list', { name: 'Payments being recorded' }),
    ).toHaveTextContent('Avi paid Alex')
    rerender(<Page known={[id(60)]} revision="5" />)
    expect(
      screen.queryByRole('list', { name: 'Payments being recorded' }),
    ).toBeNull()
    expect(localStorage.length).toBe(0)
    // A confirmed change, for a guest's save nudge (#18 part C).
    expect(changes).toHaveBeenCalledTimes(1)
    stop()
  })

  it('closing mid-record keeps the row; a refusal then offers "Fix it" back to the field', async () => {
    nav.search = pair(ME, ALEX)
    let resolve!: (o: SettleOutcome) => void
    action.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.clear(amount())
    await user.type(amount(), '10')
    await user.click(submit())
    // #8's design: the sheet may close while the payment is recorded.
    await user.keyboard('{Escape}')
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
    nav.search = ''
    rerender(<Page />)
    expect(screen.queryByLabelText('Amount')).toBeNull()
    expect(
      screen.getByRole('list', { name: 'Payments being recorded' }),
    ).toHaveTextContent('Recording…')

    await act(async () =>
      resolve({
        status: 'rejected',
        code: 'RECIPIENT_NOT_OWED',
        field: 'toId',
        message: "They're no longer owed anything.",
      }),
    )
    expect(
      screen.getByText(/^Not recorded: They're no longer owed anything\./),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Fix it' }))
    expect(nav.push).toHaveBeenLastCalledWith('/groups/g1?add=settlement', {
      scroll: false,
    })
    nav.search = 'add=settlement'
    rerender(<Page />)
    const to = await screen.findByLabelText(/^To/)
    await waitFor(() => expect(to).toHaveFocus())
    expect(to).toHaveAccessibleDescription(/no longer owed anything/)
  })

  it('a refusal shown after closing is dropped once another pair is opened', async () => {
    nav.search = pair(ME, ALEX)
    action.mockResolvedValue({
      status: 'rejected',
      code: 'AMOUNT_EXCEEDS_BALANCE',
      field: 'amount',
      message: 'At most $5.00 can be settled now.',
    })
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.click(submit())
    await screen.findAllByText(/At most \$5\.00/)
    await user.keyboard('{Escape}')
    nav.search = ''
    rerender(<Page />)
    expect(screen.getByRole('button', { name: 'Fix it' })).toBeInTheDocument()
    // Another pair replaces the refused draft: "Fix it" would open it.
    await user.click(screen.getByRole('button', { name: 'Pay Sam' }))
    nav.search = pair(ME, SAM)
    rerender(<Page />)
    await user.keyboard('{Escape}')
    nav.search = ''
    rerender(<Page />)
    expect(
      screen.queryByText(/Not recorded:/, { selector: 'p:not([aria-live])' }),
    ).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fix it' })).toBeNull()
  })

  it('retries an unanswered payment unchanged, under the same request id', async () => {
    nav.search = pair(ME, ALEX)
    action.mockResolvedValueOnce({ status: 'unknown' })
    const user = userEvent.setup()
    render(<Page />)
    await user.click(submit())
    await screen.findByText(/couldn't confirm the payment/)
    expect(submit()).toHaveTextContent('Try again')
    // Kept for a reload, in the settlement key space only.
    expect(Object.keys(localStorage)).toEqual([
      expect.stringContaining('expense-splitter:unconfirmed-settlement:'),
    ])
    action.mockResolvedValueOnce(recorded('3000', '0'))
    await user.click(submit())
    const [first, second] = action.mock.calls.map((c) => c[1])
    expect(second).toEqual(first)
    await waitFor(() => expect(localStorage.length).toBe(0))
  })

  it('a refusal after the replay check settles a retry; asks before a new id', async () => {
    nav.search = pair(ME, ALEX)
    action.mockResolvedValueOnce({ status: 'unknown' })
    const user = userEvent.setup()
    render(<Page />)
    await user.click(submit())
    await screen.findByText(/couldn't confirm the payment/)
    // Changed: confirm before sending under a new id.
    await user.clear(amount())
    await user.type(amount(), '5')
    await user.click(submit())
    expect(
      screen.getByRole('group', { name: 'Unconfirmed payment' }),
    ).toHaveFocus()
    expect(action).toHaveBeenCalledTimes(1)
    action.mockResolvedValueOnce({
      status: 'rejected',
      code: 'PAYER_NOT_OWING',
      field: 'fromId',
      stale: true,
      message: 'The payer no longer owes anything.',
    })
    await user.click(
      screen.getByRole('button', { name: 'Record as a new payment' }),
    )
    const [first, second] = action.mock.calls.map(
      (c) => c[1] as { p_request_id: string },
    )
    expect(second.p_request_id).not.toBe(first.p_request_id)
    await screen.findByRole('button', { name: /Refresh the balances/ })
    expect(screen.getByLabelText('From (who paid)')).toHaveFocus()
    expect(localStorage.length).toBe(0)
  })

  it('another shortcut never replaces an unconfirmed payment, even with no storage', async () => {
    // Storage unavailable (private mode, quota): the guard must be the
    // in-memory state, not localStorage.
    const get = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('unavailable')
      })
    const set = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('unavailable')
      })
    try {
      nav.search = pair(ME, ALEX)
      action.mockResolvedValueOnce({ status: 'unknown' })
      const user = userEvent.setup()
      const { rerender } = render(<Page />)
      await user.click(submit())
      await screen.findByText(/couldn't confirm the payment/)
      // A different row's shortcut: the URL now names Sam.
      nav.search = pair(ME, SAM)
      rerender(<Page />)
      // The draft still shows the unconfirmed payment…
      expect(screen.getByLabelText('To (who was paid)')).toHaveValue(ALEX)
      expect(amount()).toHaveValue('30.00')
      expect(submit()).toHaveTextContent('Try again')
      // …and Try again resends exactly that one.
      action.mockResolvedValueOnce(recorded('3000', '0'))
      await user.click(submit())
      const [first, second] = action.mock.calls.map((c) => c[1])
      expect(second).toEqual(first)
    } finally {
      get.mockRestore()
      set.mockRestore()
    }
  })

  it('a reload with another shortcut in the URL keeps the stored unconfirmed payment', async () => {
    // A previous visit sent a partial $10.00 to Alex with no answer…
    const stored = {
      p_group_id: ctx.groupId,
      p_request_id: id(77),
      p_from_member: ME,
      p_to_member: ALEX,
      p_amount_minor: '1000',
      p_currency: 'USD',
      p_occurred_on: '2026-12-14',
      p_note: 'cash',
    }
    localStorage.setItem(
      `expense-splitter:unconfirmed-settlement:${ctx.userId}:${ctx.groupId}:${id(77)}`,
      JSON.stringify({ userId: ctx.userId, args: stored, sentAt: 'x' }),
    )
    // …and the page reloads on Sam's shortcut URL.
    nav.search = pair(ME, SAM)
    render(<Page />)
    expect(screen.getByLabelText('To (who was paid)')).toHaveValue(ALEX)
    expect(amount()).toHaveValue('10.00')
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-14')
    expect(submit()).toHaveTextContent('Try again')
    action.mockResolvedValueOnce(recorded('1000', '2000'))
    const user = userEvent.setup()
    await user.click(submit())
    expect(action.mock.calls[0][1]).toEqual(stored)
  })

  it('a replay confirms the payment without claiming balances', async () => {
    nav.search = pair(ME, ALEX)
    const replay = recorded('3000', '0')
    if (replay.status === 'saved') replay.result.replayed = true
    action.mockResolvedValue(replay)
    const user = userEvent.setup()
    render(<Page />)
    await user.click(submit())
    await waitFor(() =>
      expect(
        screen.getAllByText(
          'Settlement recorded: you paid Alex $30.00. It had already gone through; the balances show where things stand now.',
        ),
      ).toHaveLength(2),
    )
  })

  it('without a member of your own, labels each shortcut by its pair', () => {
    const none: SettleContext = {
      ...ctx,
      meId: null,
      members: [
        { id: ME, name: 'Avi', order: 0, removed: false, net: -4500n },
        { id: ALEX, name: 'Alex', order: 1, removed: false, net: 3000n },
        { id: SAM, name: 'Sam', order: 2, removed: false, net: 1500n },
      ],
    }
    render(<Page context={none} />)
    // Avi's row and Alex's (the largest creditor) open the same pair.
    const aviToAlex = screen.getAllByRole('button', {
      name: 'Record payment: Avi to Alex',
    })
    expect(aviToAlex).toHaveLength(2)
    for (const b of aviToAlex) expect(b).toHaveTextContent('Record payment')
    expect(
      screen.getByRole('button', { name: 'Record payment: Avi to Sam' }),
    ).toBeVisible()
    expect(screen.queryByText(/you/i)).toBeNull()
  })

  it('opens blank from the general button, and Escape closes it', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Page />)
    await user.click(screen.getByRole('button', { name: 'Record a payment' }))
    expect(nav.push).toHaveBeenCalledWith('/groups/g1?add=settlement', {
      scroll: false,
    })
    nav.search = 'add=settlement'
    rerender(<Page />)
    expect(screen.getByLabelText('From (who paid)')).toHaveValue('')
    expect(amount()).toHaveValue('')
    await user.keyboard('{Escape}')
    expect(nav.replace).toHaveBeenCalledWith('/groups/g1', { scroll: false })
  })
})

// #180: a dialog at every width; modal only below lg, where it overlays
// the page.
describe('the settle sheet as a dialog', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia')
  })

  for (const wide of [false, true]) {
    it(`is modal only below lg (${wide ? 'lg' : 'below lg'}), and releases the page on close`, () => {
      mockSideColumn(wide)
      nav.search = pair(ME, ALEX)
      const { rerender } = render(<Page />)
      const sheet = screen.getByRole('dialog', { name: 'Record a payment' })
      if (wide) expect(sheet).not.toHaveAttribute('aria-modal')
      else expect(sheet).toHaveAttribute('aria-modal', 'true')
      const shortcut = screen.getByRole('button', { name: 'Pay Sam' })
      expect(Boolean(shortcut.closest('[inert]'))).toBe(!wide)
      expect(silencedLiveRegions(sheet)).toEqual([])
      nav.search = ''
      rerender(<Page />)
      expect(document.querySelector('[inert]')).toBeNull()
    })
  }
})
