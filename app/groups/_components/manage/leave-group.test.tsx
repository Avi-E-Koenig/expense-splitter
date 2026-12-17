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
})
