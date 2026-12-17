import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ManagedMember } from './members-manager'

const refresh = vi.fn()
const push = vi.fn()
const replace = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push, replace }),
}))

const action = {
  addMemberAction: vi.fn(),
  removeMemberAction: vi.fn(),
  renameMemberAction: vi.fn(),
  restoreMemberAction: vi.fn(),
  setMemberEmailAction: vi.fn(),
  updateGroupAction: vi.fn(),
  deleteGroupAction: vi.fn(),
  createGroupAction: vi.fn(),
}
vi.mock('../../manage-actions', () => action)

const { MembersManager } = await import('./members-manager')
const { GroupDetailsForm } = await import('./group-details-form')
const { DeleteGroup } = await import('./delete-group')
const { NewGroupForm } = await import('./new-group-form')

const USER = 'u1'
const GROUP = '00000000-0000-4000-8000-000000000800'
const saved = (extra = {}) => ({
  status: 'saved',
  result: { group_id: GROUP, replayed: false, ledger_revision: '4', ...extra },
})
const member = (over: Partial<ManagedMember>): ManagedMember => ({
  id: 'm1',
  name: 'Alex',
  color: '#6366F1',
  removed: false,
  isYou: false,
  balance: '$0.00',
  settled: true,
  linked: false,
  accountDeleted: false,
  invitePending: false,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('MembersManager', () => {
  const members = [
    member({ id: 'me', name: 'Sam', isYou: true }),
    member({ id: 'm1', name: 'Alex' }),
    member({ id: 'm2', name: 'Kai', balance: '−$12.00', settled: false }),
    member({ id: 'm3', name: 'Jo', removed: true }),
  ]
  const renderIt = () =>
    render(
      <MembersManager
        userId={USER}
        groupId={GROUP}
        members={members}
        guest={false}
      />,
    )

  it('offers Remove only at a zero balance, and says why otherwise', () => {
    renderIt()
    expect(screen.getByRole('button', { name: 'Remove Alex' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Remove Kai' })).toBeNull()
    expect(
      screen.getByText('Balance −$12.00: settle up before removing them.'),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Remove Sam' })).toBeNull()
    expect(
      screen.getByText('You own this group, so you stay in it.'),
    ).toBeVisible()
  })

  it('lists removed members apart, each with Restore', async () => {
    action.restoreMemberAction.mockResolvedValue(saved({ member_id: 'm3' }))
    renderIt()
    const removed = screen.getByRole('list', { name: 'Removed members' })
    await userEvent.click(
      within(removed).getByRole('button', { name: 'Restore Jo' }),
    )
    expect(action.restoreMemberAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_group_id: GROUP, p_member_id: 'm3' }),
    )
    expect(refresh).toHaveBeenCalled()
  })

  it('removes, then refreshes', async () => {
    action.removeMemberAction.mockResolvedValue(saved({ member_id: 'm1' }))
    renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Alex' }))
    expect(action.removeMemberAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_member_id: 'm1' }),
    )
    expect(refresh).toHaveBeenCalled()
  })

  it('renames inline; Cancel returns focus to Rename', async () => {
    action.renameMemberAction.mockResolvedValue({
      status: 'rejected',
      code: 'DUPLICATE_NAME',
      field: 'name',
      message: 'Someone in this group already has that name.',
    })
    renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Rename Alex' }))
    const field = screen.getByLabelText('New name for Alex')
    expect(field).toHaveFocus()
    await userEvent.clear(field)
    await userEvent.type(field, 'Kai{Enter}')
    expect(field).toHaveAccessibleDescription(
      'Someone in this group already has that name.',
    )
    expect(field).toHaveAttribute('aria-invalid', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Rename Alex' })).toHaveFocus(),
    )
  })

  it('adding a removed linked member’s name offers Restore by id', async () => {
    action.addMemberAction.mockResolvedValue({
      status: 'rejected',
      code: 'RESTORE_REQUIRES_ID',
      field: 'name',
      memberId: 'm3',
      message: 'A removed member who has an account has that name.',
    })
    action.restoreMemberAction.mockResolvedValue(saved({ member_id: 'm3' }))
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'jo{Enter}')
    await userEvent.click(
      screen.getByRole('button', { name: 'Restore Jo instead' }),
    )
    expect(action.restoreMemberAction).toHaveBeenLastCalledWith(
      USER,
      expect.objectContaining({ p_member_id: 'm3' }),
    )
    expect(
      await screen.findByText('Jo restored, with their history.'),
    ).toBeVisible()
  })

  it('says when a name restored a removed member', async () => {
    action.addMemberAction.mockResolvedValue(
      saved({ member_id: 'm3', restored: true }),
    )
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Jo{Enter}')
    expect(
      await screen.findByText(
        'Jo was in the group before: restored, with their history.',
      ),
    ).toBeVisible()
  })

  it('names a restored deleted account with the mark (#28)', async () => {
    action.addMemberAction.mockResolvedValue(
      saved({ member_id: 'm3', restored: true }),
    )
    render(
      <MembersManager
        guest={false}
        userId={USER}
        groupId={GROUP}
        members={members.map((m) =>
          m.id === 'm3' ? { ...m, accountDeleted: true } : m,
        )}
      />,
    )
    await userEvent.type(screen.getByLabelText('Name'), 'jo{Enter}')
    expect(
      await screen.findByText(
        'Jo (deleted account) was in the group before: restored, with their history.',
      ),
    ).toBeVisible()
  })

  it('names every colour, and picks one no active member uses', () => {
    renderIt()
    const colours = within(screen.getByRole('group', { name: 'Colour' }))
    expect(colours.getAllByRole('radio')).toHaveLength(8)
    // Everyone active is Indigo: the first free one is Teal.
    expect(colours.getByRole('radio', { name: 'Teal' })).toBeChecked()
  })

  it('retries an unconfirmed add under the same request id', async () => {
    action.addMemberAction
      .mockResolvedValueOnce({ status: 'unknown' })
      .mockResolvedValueOnce(saved({ member_id: 'm9', restored: false }))
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Robin{Enter}')
    expect(
      await screen.findByText(/We couldn't confirm that change/),
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Add member' }))
    const [first, second] = action.addMemberAction.mock.calls.map(
      (c) => c[1].p_request_id,
    )
    expect(second).toBe(first)
    expect(await screen.findByText('Robin added.')).toBeVisible()
  })

  it('reopening Rename starts from the current name', async () => {
    const { rerender } = renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Rename Alex' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // The page refreshed with the new name (a rename saved meanwhile).
    rerender(
      <MembersManager
        guest={false}
        userId={USER}
        groupId={GROUP}
        members={members.map((m) => (m.id === 'm1' ? { ...m, name: 'Al' } : m))}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Rename Al' }))
    expect(screen.getByLabelText('New name for Al')).toHaveValue('Al')
  })

  it('freezes the add form while it saves', async () => {
    let answer: (v: unknown) => void = () => {}
    action.addMemberAction.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    renderIt()
    const field = screen.getByLabelText('Name')
    await userEvent.type(field, 'Robin{Enter}')
    expect(field).toHaveAttribute('readonly')
    await userEvent.type(field, 'xyz')
    expect(field).toHaveValue('Robin')
    expect(screen.getByRole('radio', { name: 'Teal' })).toBeDisabled()
    answer(saved({ member_id: 'm9', restored: false }))
    expect(await screen.findByText('Robin added.')).toBeVisible()
    expect(field).toHaveValue('')
    expect(field).not.toHaveAttribute('readonly')
  })

  it('editing the name withdraws a restore offer made for the old one', async () => {
    action.addMemberAction.mockResolvedValue({
      status: 'rejected',
      code: 'RESTORE_REQUIRES_ID',
      field: 'name',
      memberId: 'm3',
      message: 'A removed member who has an account has that name.',
    })
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Jo{Enter}')
    expect(
      screen.getByRole('button', { name: 'Restore Jo instead' }),
    ).toBeVisible()
    await userEvent.type(screen.getByLabelText('Name'), 'hn')
    expect(
      screen.queryByRole('button', { name: 'Restore Jo instead' }),
    ).toBeNull()
  })

  it('after a remove, focus follows the member to Removed, and it is said', async () => {
    action.removeMemberAction.mockResolvedValue(saved({ member_id: 'm1' }))
    const { rerender } = renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Alex' }))
    // The refresh moves Alex to the removed list.
    rerender(
      <MembersManager
        guest={false}
        userId={USER}
        groupId={GROUP}
        members={members.map((m) =>
          m.id === 'm1' ? { ...m, removed: true } : m,
        )}
      />,
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Restore Alex' }),
      ).toHaveFocus(),
    )
    expect(
      screen.getByText(
        'Alex removed. Their name stays on past expenses and payments.',
      ),
    ).toBeVisible()
  })

  it('after a restore, focus follows the member back, and it is said', async () => {
    action.restoreMemberAction.mockResolvedValue(saved({ member_id: 'm3' }))
    const { rerender } = renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Restore Jo' }))
    rerender(
      <MembersManager
        guest={false}
        userId={USER}
        groupId={GROUP}
        members={members.map((m) =>
          m.id === 'm3' ? { ...m, removed: false } : m,
        )}
      />,
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Rename Jo' })).toHaveFocus(),
    )
    expect(screen.getByText('Jo restored, with their history.')).toBeVisible()
  })

  it('keeps the unconfirmed request id through a refusal that never reached the RPC', async () => {
    action.addMemberAction
      .mockResolvedValueOnce({ status: 'unknown' })
      .mockResolvedValueOnce({
        status: 'rejected',
        code: 'NOT_AUTHENTICATED',
        message: 'Your session ended. Sign in again.',
      })
      .mockResolvedValueOnce(saved({ member_id: 'm9', restored: false }))
      .mockResolvedValueOnce(saved({ member_id: 'm10', restored: false }))
    renderIt()
    const field = screen.getByLabelText('Name')
    await userEvent.type(field, 'Robin{Enter}')
    await screen.findByText(/We couldn't confirm that change/)
    await userEvent.click(screen.getByRole('button', { name: 'Add member' }))
    await screen.findByText('Your session ended. Sign in again.')
    await userEvent.click(screen.getByRole('button', { name: 'Add member' }))
    await screen.findByText('Robin added.')
    await userEvent.type(field, 'Kim{Enter}')
    await screen.findByText('Kim added.')
    const ids = action.addMemberAction.mock.calls.map((c) => c[1].p_request_id)
    // The three attempts at Robin share one id; Kim, after the save, is new.
    expect(new Set(ids.slice(0, 3)).size).toBe(1)
    expect(ids[3]).not.toBe(ids[0])
  })

  it('unknown → a PostgREST 401 "JWT expired" → the retry reuses the id', async () => {
    action.addMemberAction
      .mockResolvedValueOnce({ status: 'unknown' })
      .mockResolvedValueOnce({
        status: 'rejected',
        code: 'JWT expired',
        message: "That change couldn't be saved. Check it and try again.",
      })
      .mockResolvedValueOnce(saved({ member_id: 'm9', restored: false }))
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Robin{Enter}')
    await screen.findByText(/We couldn't confirm that change/)
    await userEvent.click(screen.getByRole('button', { name: 'Add member' }))
    await screen.findByText(
      "That change couldn't be saved. Check it and try again.",
    )
    await userEvent.click(screen.getByRole('button', { name: 'Add member' }))
    await screen.findByText('Robin added.')
    const ids = action.addMemberAction.mock.calls.map((c) => c[1].p_request_id)
    expect(new Set(ids).size).toBe(1)
  })

  it('marks a deleted account in names and labels; a rename edits the stored name (#28)', async () => {
    action.removeMemberAction.mockResolvedValue(saved({ member_id: 'm1' }))
    const gone = members.map((m) =>
      m.id === 'm1' ? { ...m, accountDeleted: true } : m,
    )
    const { rerender } = render(
      <MembersManager
        guest={false}
        userId={USER}
        groupId={GROUP}
        members={gone}
      />,
    )
    const rename = screen.getByRole('button', {
      name: 'Rename Alex (deleted account)',
    })
    expect(rename.closest('li')).toHaveTextContent('Alex (deleted account)')
    expect(
      screen.getByRole('button', { name: 'Rename Kai' }).closest('li'),
    ).not.toHaveTextContent('deleted account')
    await userEvent.click(rename)
    expect(
      screen.getByLabelText('New name for Alex (deleted account)'),
    ).toHaveValue('Alex')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await userEvent.click(
      screen.getByRole('button', { name: 'Remove Alex (deleted account)' }),
    )
    rerender(
      <MembersManager
        guest={false}
        userId={USER}
        groupId={GROUP}
        members={gone.map((m) => (m.id === 'm1' ? { ...m, removed: true } : m))}
      />,
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Restore Alex (deleted account)' }),
      ).toHaveFocus(),
    )
    expect(
      screen.getByText(
        'Alex (deleted account) removed. Their name stays on past expenses and payments.',
      ),
    ).toBeInTheDocument()
  })
})

describe('GroupDetailsForm', () => {
  const group = {
    id: GROUP,
    name: 'Trip',
    description: null,
    currency: 'USD',
  }

  it('locks the currency once there are transactions, and says why', () => {
    render(
      <GroupDetailsForm
        userId={USER}
        group={group}
        currencies={['USD', 'EUR']}
        currencyLocked
      />,
    )
    const select = screen.getByLabelText('Currency')
    expect(select).toBeDisabled()
    expect(select).toHaveAccessibleDescription(
      'The currency can’t change once the group has an expense or a payment.',
    )
  })

  it('saves and announces it; a field refusal focuses the field', async () => {
    action.updateGroupAction
      .mockResolvedValueOnce({
        status: 'rejected',
        code: 'CURRENCY_LOCKED',
        field: 'currency',
        message:
          "The currency can't change once the group has expenses or payments.",
      })
      .mockResolvedValueOnce(saved())
    render(
      <GroupDetailsForm
        userId={USER}
        group={group}
        currencies={['USD', 'EUR']}
        currencyLocked={false}
      />,
    )
    await userEvent.selectOptions(screen.getByLabelText('Currency'), 'EUR')
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }))
    expect(screen.getByLabelText('Currency')).toHaveFocus()
    await userEvent.selectOptions(screen.getByLabelText('Currency'), 'USD')
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(refresh).toHaveBeenCalled()
  })
})

describe('DeleteGroup', () => {
  const props = {
    userId: USER,
    group: { id: GROUP, name: 'Trip to Japan' },
    ledgerRevision: '17',
    expenses: 13,
    payments: 1,
    afterDelete: '/groups/other',
  }

  beforeAll(() => {
    // jsdom has no showModal.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  })

  it('is offered only once everyone is settled', () => {
    render(<DeleteGroup {...props} settled={false} />)
    expect(screen.queryByRole('button', { name: 'Delete group…' })).toBeNull()
    expect(
      screen.getByText('A group can be deleted once everyone is settled up.'),
    ).toBeVisible()
  })

  it('confirms with what goes, sends the revision shown, then leaves', async () => {
    action.deleteGroupAction.mockResolvedValue(saved({ deleted: true }))
    render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Delete “Trip to Japan”?',
    })
    expect(dialog).toHaveAccessibleDescription(
      'This permanently removes 13 expenses and 1 payment for everyone in the group. It can’t be undone.',
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete group' }),
    )
    expect(action.deleteGroupAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_group_id: GROUP, p_expected_revision: '17' }),
    )
    expect(replace).toHaveBeenCalledWith('/groups/other')
  })

  it('on a stale revision, closes the confirm and asks for a new one', async () => {
    action.deleteGroupAction.mockResolvedValue({
      status: 'rejected',
      code: 'STALE_REVISION',
      message: 'The group changed since you opened this.',
    })
    render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    expect(refresh).toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByText(/^The group changed since you opened the confirmation/),
    ).toHaveFocus()
  })

  it('a change while open closes it; the next confirm sends the new revision', async () => {
    action.deleteGroupAction.mockResolvedValue(saved({ deleted: true }))
    const { rerender } = render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    rerender(
      <DeleteGroup {...props} settled ledgerRevision="18" expenses={14} />,
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(action.deleteGroupAction).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      /removes 14 expenses/,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    expect(action.deleteGroupAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_expected_revision: '18' }),
    )
  })

  it('no longer settled while open: the confirm closes, nothing is sent', async () => {
    const { rerender } = render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    rerender(<DeleteGroup {...props} settled={false} />)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('button', { name: 'Delete group' })).toBeNull()
    expect(action.deleteGroupAction).not.toHaveBeenCalled()
  })

  it('while deleting, Cancel is disabled, Escape is blocked, and a change waits (#154)', async () => {
    let answer!: (v: unknown) => void
    action.deleteGroupAction.mockReturnValue(new Promise((r) => (answer = r)))
    const { rerender } = render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    const dialog = screen.getByRole('dialog')
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
    expect(cancel).toBeDisabled()
    expect(
      within(dialog).getByRole('button', { name: 'Deleting…' }),
    ).toBeDisabled()
    const escape = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    // A refresh mid-flight doesn't close it: the answer decides.
    rerender(<DeleteGroup {...props} settled ledgerRevision="18" />)
    expect(screen.getByRole('dialog')).toBeVisible()
    await act(async () => answer(saved({ deleted: true })))
    expect(replace).toHaveBeenCalledWith('/groups/other')
  })

  it('a native close mid-delete reopens the confirm for its answer', async () => {
    let answer!: (v: unknown) => void
    action.deleteGroupAction.mockReturnValue(new Promise((r) => (answer = r)))
    render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    // The browser closes it anyway (Chrome lets a repeated Escape through
    // a prevented cancel), then fires close.
    act(() => {
      dialog.close()
      dialog.dispatchEvent(new Event('close'))
    })
    expect(dialog.open).toBe(true)
    await act(async () => answer({ status: 'unknown' }))
    // The unconfirmed answer is shown, and the delete can be retried.
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(
      within(dialog).getByText(/couldn.t confirm that change/),
    ).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'Delete group' }),
    ).toBeEnabled()
  })

  it('closed mid-delete, answered before the close event: the confirm reopens', async () => {
    let answer!: (v: unknown) => void
    action.deleteGroupAction.mockReturnValue(new Promise((r) => (answer = r)))
    render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    // The browser closes it, and its close event is queued: the answer
    // lands first, with the delete no longer pending.
    act(() => dialog.close())
    await act(async () => answer({ status: 'unknown' }))
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    expect(dialog.open).toBe(true)
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(
      within(dialog).getByText(/couldn.t confirm that change/),
    ).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'Delete group' }),
    ).toBeEnabled()
  })

  it('a change mid-delete, then no answer: the notice says it is unconfirmed', async () => {
    let fail!: (e: unknown) => void
    action.deleteGroupAction.mockReturnValue(
      new Promise((_, reject) => (fail = reject)),
    )
    const { rerender } = render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    rerender(<DeleteGroup {...props} settled ledgerRevision="18" />)
    await act(async () => fail(new TypeError('Failed to fetch')))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const notice = screen.getByText(/^The group changed since you opened/)
    expect(notice).toHaveTextContent(/couldn.t confirm that change/)
    expect(notice).toHaveFocus()
  })

  it('once the delete is answered, Escape and Cancel work again', async () => {
    action.deleteGroupAction.mockResolvedValue({ status: 'unknown' })
    render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    const dialog = screen.getByRole('dialog')
    const escape = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('DeleteGroup: every ordering of a close and the answer (#157)', () => {
  const props = {
    userId: USER,
    group: { id: GROUP, name: 'Trip to Japan' },
    ledgerRevision: '17',
    expenses: 13,
    payments: 1,
    afterDelete: '/groups/other',
  }
  const REFUSED = 'Only the owner can delete this group.'
  const UNCONFIRMED_RE = /couldn.t confirm that change/
  const CHANGED_RE = /^The group changed since you opened the confirmation/
  type Kind =
    'saved' | 'unknown' | 'network' | 'stale' | 'unsettled' | 'refused'
  const settle: Record<
    Kind,
    (ok: (v: unknown) => void, fail: (e: unknown) => void) => void
  > = {
    saved: (ok) => ok(saved({ deleted: true })),
    unknown: (ok) => ok({ status: 'unknown' }),
    network: (_, fail) => fail(new TypeError('Failed to fetch')),
    stale: (ok) =>
      ok({ status: 'rejected', code: 'STALE_REVISION', message: 'Stale.' }),
    unsettled: (ok) =>
      ok({ status: 'rejected', code: 'GROUP_NOT_SETTLED', message: 'Owed.' }),
    refused: (ok) =>
      ok({ status: 'rejected', code: 'NOT_OWNER', message: REFUSED }),
  }
  const orders = ['answer', 'close, event, answer', 'close, answer, event']
  const cases = orders.flatMap((order) =>
    (Object.keys(settle) as Kind[]).flatMap((kind) =>
      [false, true].map((change) => ({ order, kind, change })),
    ),
  )

  beforeAll(() => {
    // Like a browser reopening it while its buttons are disabled: focus
    // goes to the dialog itself.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
      this.tabIndex = -1
      this.focus()
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  })

  afterAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
  })

  it.each(cases)(
    '$order, $kind, revision changed mid-delete: $change',
    async ({ order, kind, change }) => {
      let ok!: (v: unknown) => void
      let fail!: (e: unknown) => void
      action.deleteGroupAction.mockReturnValue(
        new Promise((res, rej) => ((ok = res), (fail = rej))),
      )
      const { rerender } = render(<DeleteGroup {...props} settled />)
      const opener = screen.getByRole('button', { name: 'Delete group…' })
      await userEvent.click(opener)
      const dialog = screen.getByRole<HTMLDialogElement>('dialog')
      await userEvent.click(
        within(dialog).getByRole('button', { name: 'Delete group' }),
      )
      if (change)
        rerender(<DeleteGroup {...props} settled ledgerRevision="18" />)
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

      const notice = screen.getByRole('status')
      if (kind === 'saved') {
        expect(replace).toHaveBeenCalledWith('/groups/other')
        return
      }
      expect(replace).not.toHaveBeenCalled()
      const message =
        kind === 'refused'
          ? REFUSED
          : kind === 'unknown' || kind === 'network'
            ? UNCONFIRMED_RE
            : null
      if (kind === 'stale' || kind === 'unsettled' || change) {
        // The confirm is closed: the notice says why, and has focus.
        await waitFor(() => expect(dialog.open).toBe(false))
        expect(notice).toHaveTextContent(CHANGED_RE)
        if (message) expect(notice).toHaveTextContent(message)
        expect(notice).toHaveFocus()
        expect(opener).toBeEnabled()
      } else {
        // Still the confirm: the answer is shown in it, focus is in it,
        // and the delete can be retried.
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
          within(dialog).getByRole('button', { name: 'Delete group' }),
        ).toBeEnabled()
        expect(notice).toBeEmptyDOMElement()
      }
    },
  )
})

describe('NewGroupForm', () => {
  it('checks both names first, then creates and opens the group', async () => {
    action.createGroupAction.mockResolvedValue(
      saved({ member_id: 'm1', ledger_revision: '0' }),
    )
    render(
      <NewGroupForm userId={USER} currencies={['USD', 'EUR']} defaultName="" />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Create group' }))
    expect(screen.getByLabelText('Group name')).toHaveFocus()
    expect(screen.getByLabelText('Group name')).toHaveAccessibleDescription(
      'Give the group a name.',
    )
    expect(action.createGroupAction).not.toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Group name'), ' Ski trip ')
    await userEvent.type(
      screen.getByLabelText('Your name in this group'),
      'Sam',
    )
    await userEvent.selectOptions(screen.getByLabelText('Currency'), 'EUR')
    await userEvent.click(screen.getByRole('radio', { name: 'Teal' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create group' }))
    expect(action.createGroupAction).toHaveBeenCalledWith(USER, {
      p_request_id: expect.any(String),
      p_name: 'Ski trip',
      p_description: null,
      p_currency: 'EUR',
      p_owner_name: 'Sam',
      p_avatar_color: '#14B8A6',
    })
    expect(push).toHaveBeenCalledWith(`/groups/${GROUP}`)
  })
})
