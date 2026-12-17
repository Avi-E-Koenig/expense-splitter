import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const refresh = vi.fn()
const replace = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace }),
}))

const leaveGroupAction = vi.fn()
vi.mock('../../manage-actions', () => ({ leaveGroupAction }))

const { LeaveGroup } = await import('./leave-group')

const USER = 'u1'
const GROUP = '00000000-0000-4000-8000-000000000800'
const props = {
  userId: USER,
  group: { id: GROUP, name: 'Trip to Japan' },
  ledgerRevision: '17',
}
const owes = { tone: 'owe', amount: '$45.00' } as const

beforeAll(() => {
  // jsdom has no showModal.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
})

beforeEach(() => {
  vi.clearAllMocks()
})

const openConfirm = () =>
  userEvent.click(screen.getByRole('button', { name: 'Leave group…' }))

describe('LeaveGroup', () => {
  it('says what the caller owes, sends the revision shown, then goes to /groups', async () => {
    leaveGroupAction.mockResolvedValue({
      status: 'saved',
      result: {
        group_id: GROUP,
        member_id: 'm1',
        replayed: false,
        ledger_revision: '18',
      },
    })
    render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    const dialog = screen.getByRole('dialog', {
      name: 'Leave “Trip to Japan”?',
    })
    expect(dialog).toHaveAccessibleDescription(
      'You owe $45.00 in this group. Leaving doesn’t settle it: the balance stays on your name, and the others still see it. Your name stays on past expenses and payments so the balances still add up. Only the owner can add you back.',
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Leave group' }),
    )
    expect(leaveGroupAction).toHaveBeenCalledWith(USER, {
      p_group_id: GROUP,
      p_expected_revision: '17',
      p_request_id: expect.any(String),
    })
    expect(replace).toHaveBeenCalledWith('/groups')
  })

  it('words an amount owed and a settled balance', async () => {
    const { rerender } = render(
      <LeaveGroup {...props} balance={{ tone: 'owed', amount: '$5.00' }} />,
    )
    await openConfirm()
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      /^You are owed \$5\.00 in this group\. Leaving doesn’t settle it/,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    rerender(<LeaveGroup {...props} balance={{ tone: 'settled' }} />)
    await openConfirm()
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      'You’re settled up in this group. Your name stays on past expenses and payments so the balances still add up. Only the owner can add you back.',
    )
  })

  it('offers nothing while the balance is unreadable', () => {
    render(<LeaveGroup {...props} balance={null} />)
    expect(screen.queryByRole('button', { name: 'Leave group…' })).toBeNull()
    expect(
      screen.getByText(/^Your balance can’t be checked right now/),
    ).toBeVisible()
  })

  it('on a stale revision, closes the confirm, refreshes and focuses the notice', async () => {
    leaveGroupAction.mockResolvedValue({
      status: 'rejected',
      code: 'STALE_REVISION',
      message: 'The group changed since you opened this.',
    })
    render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    expect(refresh).toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByText(/^The group changed since you opened the confirmation/),
    ).toHaveFocus()
  })

  it('no longer a member (removed meanwhile): goes to /groups too', async () => {
    leaveGroupAction.mockResolvedValue({
      status: 'rejected',
      code: 'NOT_A_MEMBER',
      message: "You're no longer a member of this group.",
    })
    render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    expect(replace).toHaveBeenCalledWith('/groups')
  })

  it('an unconfirmed leave stays open and retries under the same request id', async () => {
    leaveGroupAction.mockResolvedValueOnce({ status: 'unknown' })
    render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      /couldn't confirm that change/,
    )
    leaveGroupAction.mockResolvedValueOnce({
      status: 'saved',
      result: {
        group_id: GROUP,
        member_id: 'm1',
        replayed: true,
        ledger_revision: '18',
      },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    const [first, second] = leaveGroupAction.mock.calls.map(
      (c) => (c[1] as { p_request_id: string }).p_request_id,
    )
    expect(second).toBe(first)
    expect(replace).toHaveBeenCalledWith('/groups')
  })

  it('while leaving, Cancel is disabled, Escape is blocked, and a change waits', async () => {
    let answer!: (v: unknown) => void
    leaveGroupAction.mockReturnValue(new Promise((r) => (answer = r)))
    const { rerender } = render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    const dialog = screen.getByRole('dialog')
    expect(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    ).toBeDisabled()
    expect(
      within(dialog).getByRole('button', { name: 'Leaving…' }),
    ).toBeDisabled()
    const escape = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    // A refresh mid-flight doesn't close it: the answer decides.
    rerender(<LeaveGroup {...props} ledgerRevision="18" balance={owes} />)
    expect(screen.getByRole('dialog')).toBeVisible()
    await act(async () => {
      answer({
        status: 'saved',
        result: {
          group_id: GROUP,
          member_id: 'm1',
          replayed: false,
          ledger_revision: '18',
        },
      })
    })
    expect(replace).toHaveBeenCalledWith('/groups')
  })

  it('a native close mid-leave reopens the confirm for its answer', async () => {
    let answer!: (v: unknown) => void
    leaveGroupAction.mockReturnValue(new Promise((r) => (answer = r)))
    render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    // The browser closes it anyway (Chrome lets a repeated Escape through
    // a prevented cancel), then fires close.
    act(() => dialog.close())
    expect(dialog.open).toBe(true)
    await act(async () => answer({ status: 'unknown' }))
    // The unconfirmed answer is shown, and the leave can be retried.
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(
      within(dialog).getByText(/couldn.t confirm that change/),
    ).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'Leave group' }),
    ).toBeEnabled()
  })

  it('closed mid-leave, answered before the close event: the confirm reopens', async () => {
    let answer!: (v: unknown) => void
    leaveGroupAction.mockReturnValue(new Promise((r) => (answer = r)))
    render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    // The browser closes it, and its close event is queued: the answer
    // lands first, with the leave no longer pending.
    act(() => {
      dialog.open = false
    })
    await act(async () => answer({ status: 'unknown' }))
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    expect(dialog.open).toBe(true)
    expect(
      within(dialog).getByText(/couldn.t confirm that change/),
    ).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'Leave group' }),
    ).toBeEnabled()
  })

  it('a change mid-leave, then no answer: the notice says it is unconfirmed', async () => {
    let fail!: (e: unknown) => void
    leaveGroupAction.mockReturnValue(
      new Promise((_, reject) => (fail = reject)),
    )
    const { rerender } = render(<LeaveGroup {...props} balance={owes} />)
    await openConfirm()
    await userEvent.click(screen.getByRole('button', { name: 'Leave group' }))
    rerender(<LeaveGroup {...props} ledgerRevision="18" balance={owes} />)
    await act(async () => fail(new TypeError('Failed to fetch')))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const notice = screen.getByText(/^The group changed since you opened/)
    expect(notice).toHaveTextContent(/couldn.t confirm that change/)
    expect(notice).toHaveFocus()
  })
})

describe('LeaveGroup: every ordering of a close and the answer', () => {
  const REFUSED = 'The owner can’t leave the group.'
  const UNCONFIRMED_RE = /couldn.t confirm that change/
  const CHANGED_RE = /^The group changed since you opened the confirmation/
  type Kind =
    'saved' | 'unknown' | 'network' | 'stale' | 'notMember' | 'refused'
  const settle: Record<
    Kind,
    (ok: (v: unknown) => void, fail: (e: unknown) => void) => void
  > = {
    saved: (ok) =>
      ok({
        status: 'saved',
        result: {
          group_id: GROUP,
          member_id: 'm1',
          replayed: false,
          ledger_revision: '18',
        },
      }),
    unknown: (ok) => ok({ status: 'unknown' }),
    network: (_, fail) => fail(new TypeError('Failed to fetch')),
    stale: (ok) =>
      ok({ status: 'rejected', code: 'STALE_REVISION', message: 'Stale.' }),
    notMember: (ok) =>
      ok({ status: 'rejected', code: 'NOT_A_MEMBER', message: 'Gone.' }),
    refused: (ok) =>
      ok({ status: 'rejected', code: 'OWNER_CANNOT_LEAVE', message: REFUSED }),
  }
  const orders = ['answer', 'close, event, answer', 'close, answer, event']
  const cases = orders.flatMap((order) =>
    (Object.keys(settle) as Kind[]).flatMap((kind) =>
      [false, true].map((change) => ({ order, kind, change })),
    ),
  )

  let closeSpy: { mockRestore: () => void } | undefined
  let showSpy: { mockRestore: () => void } | undefined
  afterEach(() => {
    closeSpy?.mockRestore()
    showSpy?.mockRestore()
  })

  it.each(cases)(
    '$order, $kind, revision changed mid-leave: $change',
    async ({ order, kind, change }) => {
      // The close below is the browser's own: no event until dispatched.
      closeSpy = vi
        .spyOn(HTMLDialogElement.prototype, 'close')
        .mockImplementation(function (this: HTMLDialogElement) {
          this.open = false
        })
      // Like a browser reopening it while its buttons are disabled: focus
      // goes to the dialog itself.
      showSpy = vi
        .spyOn(HTMLDialogElement.prototype, 'showModal')
        .mockImplementation(function (this: HTMLDialogElement) {
          this.open = true
          this.tabIndex = -1
          this.focus()
        })
      let ok!: (v: unknown) => void
      let fail!: (e: unknown) => void
      leaveGroupAction.mockReturnValue(
        new Promise((res, rej) => ((ok = res), (fail = rej))),
      )
      const { rerender } = render(<LeaveGroup {...props} balance={owes} />)
      const opener = screen.getByRole('button', { name: 'Leave group…' })
      await userEvent.click(opener)
      const dialog = screen.getByRole<HTMLDialogElement>('dialog')
      await userEvent.click(
        within(dialog).getByRole('button', { name: 'Leave group' }),
      )
      if (change)
        rerender(<LeaveGroup {...props} ledgerRevision="18" balance={owes} />)
      // The browser closes it (a repeated Escape gets through) and gives
      // focus back to the opener; its close event is queued.
      const nativeClose = () =>
        act(() => {
          dialog.close()
          opener.focus()
        })
      const closeEvent = () =>
        act(() => {
          dialog.dispatchEvent(new Event('close'))
        })
      const answer = () => act(async () => settle[kind](ok, fail))
      if (order === 'answer') await answer()
      if (order === 'close, event, answer') {
        nativeClose()
        closeEvent()
        await answer()
      }
      if (order === 'close, answer, event') {
        nativeClose()
        await answer()
        closeEvent()
      }

      const notice = opener
        .closest('section')!
        .querySelector<HTMLElement>('[aria-live="polite"]')!
      if (kind === 'saved' || kind === 'notMember') {
        expect(replace).toHaveBeenCalledWith('/groups')
        return
      }
      expect(replace).not.toHaveBeenCalled()
      const message =
        kind === 'refused'
          ? REFUSED
          : kind === 'unknown' || kind === 'network'
            ? UNCONFIRMED_RE
            : null
      if (kind === 'stale' || change) {
        // The confirm is closed: the notice says why, and has focus.
        await waitFor(() => expect(dialog.open).toBe(false))
        expect(notice).toHaveTextContent(CHANGED_RE)
        if (message) expect(notice).toHaveTextContent(message)
        expect(notice).toHaveFocus()
        expect(opener).toBeEnabled()
      } else {
        // Still the confirm: the answer is shown in it, focus is in it,
        // and the leave can be retried.
        expect(dialog.open).toBe(true)
        expect(screen.getByRole('dialog')).toBeVisible()
        expect(within(dialog).getByRole('alert')).toHaveTextContent(message!)
        expect(dialog.contains(document.activeElement)).toBe(true)
        // Reopened by the browser's close: focus is on Cancel, not left
        // on the dialog itself.
        if (order !== 'answer') {
          expect(
            within(dialog).getByRole('button', { name: 'Cancel' }),
          ).toHaveFocus()
        }
        expect(
          within(dialog).getByRole('button', { name: 'Leave group' }),
        ).toBeEnabled()
        expect(notice).toBeEmptyDOMElement()
      }
    },
  )
})
