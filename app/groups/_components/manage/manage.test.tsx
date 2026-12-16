import { render, screen, waitFor, within } from '@testing-library/react'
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
    render(<MembersManager userId={USER} groupId={GROUP} members={members} />)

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

  it('on a stale revision, explains and refreshes', async () => {
    action.deleteGroupAction.mockResolvedValue({
      status: 'rejected',
      code: 'STALE_REVISION',
      message: 'The group changed since you opened this.',
    })
    render(<DeleteGroup {...props} settled />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete group…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete group' }))
    expect(
      await screen.findByText('The group changed since you opened this.'),
    ).toBeVisible()
    expect(refresh).toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })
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
