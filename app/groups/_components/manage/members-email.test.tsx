import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ManagedMember } from './members-manager'

// #19: members by email in the owner's member list
// (docs/members-email.md). The address is never shown back (D3).

const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}))

const action = {
  addMemberAction: vi.fn(),
  removeMemberAction: vi.fn(),
  renameMemberAction: vi.fn(),
  restoreMemberAction: vi.fn(),
  setMemberEmailAction: vi.fn(),
}
vi.mock('../../manage-actions', () => action)

const { MembersManager } = await import('./members-manager')

const USER = 'u1'
const GROUP = '00000000-0000-4000-8000-000000000800'
const saved = (extra = {}) => ({
  status: 'saved',
  result: { group_id: GROUP, replayed: false, ledger_revision: '4', ...extra },
})
const refused = (code: string, message: string, field?: string) => ({
  status: 'rejected',
  code,
  message,
  ...(field && { field }),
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
const members = [
  member({ id: 'me', name: 'Sam', isYou: true, linked: true }),
  member({ id: 'm1', name: 'Alex' }),
  member({ id: 'm2', name: 'Kai', invitePending: true }),
  member({ id: 'm3', name: 'Robin', linked: true }),
  member({ id: 'm4', name: 'Jo', removed: true }),
  member({ id: 'm5', name: 'Lee', accountDeleted: true }),
]
const renderIt = (guest = false, list = members) =>
  render(
    <MembersManager
      userId={USER}
      groupId={GROUP}
      members={list}
      guest={guest}
    />,
  )

/** A promise the test answers when it chooses. */
function held() {
  let answer: (v: unknown) => void = () => {}
  const promise = new Promise((resolve) => (answer = resolve))
  return { promise, answer: (v: unknown) => answer(v) }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('per-row email actions', () => {
  it('only a member without an account, active and not deleted, takes one', () => {
    renderIt()
    expect(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    ).toBeVisible()
    for (const name of ['Sam', 'Robin', 'Jo', 'Lee']) {
      expect(
        screen.queryByRole('button', { name: new RegExp(`email for ${name}`) }),
      ).toBeNull()
    }
  })

  it('a pending invite says so, with Change email and Cancel invite', () => {
    renderIt()
    const kai = screen
      .getByRole('button', { name: 'Change email for Kai' })
      .closest('li')!
    expect(within(kai).getByText('Invite pending')).toBeVisible()
    expect(
      within(kai).getByRole('button', { name: 'Cancel invite for Kai' }),
    ).toBeVisible()
    expect(within(kai).queryByText(/@/)).toBeNull()
  })

  it('adds an email: checked first, sent normalized, never shown back', async () => {
    action.setMemberEmailAction.mockResolvedValue(
      saved({ member_id: 'm1', invite_pending: true }),
    )
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    )
    const field = screen.getByLabelText('Email for Alex')
    expect(field).toHaveFocus()
    await userEvent.type(field, 'not-an-email{Enter}')
    expect(field).toHaveAccessibleDescription(
      expect.stringContaining('Enter an email address like name@example.com.'),
    )
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(action.setMemberEmailAction).not.toHaveBeenCalled()

    await userEvent.clear(field)
    await userEvent.type(field, '  Alex@Example.COM {Enter}')
    expect(action.setMemberEmailAction).toHaveBeenCalledWith(USER, {
      p_group_id: GROUP,
      p_member_id: 'm1',
      p_email: 'alex@example.com',
      p_request_id: expect.any(String),
    })
    expect(
      await screen.findByText(
        'Invite pending for Alex: they join when they sign in with that email.',
      ),
    ).toBeVisible()
    expect(refresh).toHaveBeenCalled()
    expect(screen.queryByLabelText('Email for Alex')).toBeNull()
    expect(screen.queryByText(/example\.com/i)).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    ).toHaveFocus()
  })

  it('Change email starts empty: the address isn’t readable', async () => {
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Change email for Kai' }),
    )
    expect(screen.getByLabelText('Email for Kai')).toHaveValue('')
  })

  it('a duplicate is the field’s error and focuses it', async () => {
    action.setMemberEmailAction.mockResolvedValue(
      refused(
        'DUPLICATE_EMAIL',
        'Someone in this group already has that email.',
        'email',
      ),
    )
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    )
    const field = screen.getByLabelText('Email for Alex')
    await userEvent.type(field, 'kai@example.com{Enter}')
    expect(
      await screen.findByText('Someone in this group already has that email.'),
    ).toBeVisible()
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    // Typing again withdraws the refusal.
    await userEvent.type(field, 'x')
    expect(field).not.toHaveAttribute('aria-invalid')
  })

  it('a refusal about the member is the form’s alert', async () => {
    action.setMemberEmailAction.mockResolvedValue(
      refused(
        'MEMBER_LINKED',
        'That member is already linked to an account. Reload to see it.',
      ),
    )
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    )
    await userEvent.type(
      screen.getByLabelText('Email for Alex'),
      'alex@example.com{Enter}',
    )
    const alert = await screen.findByText(
      'That member is already linked to an account. Reload to see it.',
    )
    expect(alert.closest('[role="alert"]')).not.toBeNull()
    // Not the field's error: the address itself was fine.
    expect(screen.getByLabelText('Email for Alex')).not.toHaveAttribute(
      'aria-invalid',
    )
  })

  it('while a save is out, the form can’t be resubmitted or dismissed', async () => {
    const reply = held()
    action.setMemberEmailAction.mockReturnValue(reply.promise)
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    )
    const field = screen.getByLabelText('Email for Alex')
    await userEvent.type(field, 'alex@example.com{Enter}')
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(field).toHaveAttribute('readonly')
    await userEvent.keyboard('{Escape}')
    expect(screen.getByLabelText('Email for Alex')).toBeVisible()
    await userEvent.keyboard('{Enter}')
    expect(action.setMemberEmailAction).toHaveBeenCalledTimes(1)
    reply.answer(saved({ member_id: 'm1', invite_pending: true }))
    expect(await screen.findByText(/Invite pending for Alex/)).toBeVisible()
  })

  it('Escape and Cancel close it otherwise, focus back on the button', async () => {
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    )
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByLabelText('Email for Alex')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Add email for Alex' }),
    ).toHaveFocus()
  })

  it('cancels an invite with a null email, says so, keeps focus in the row', async () => {
    const reply = held()
    action.setMemberEmailAction.mockReturnValue(reply.promise)
    renderIt()
    const cancel = screen.getByRole('button', { name: 'Cancel invite for Kai' })
    await userEvent.click(cancel)
    expect(cancel).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Change email for Kai' }),
    ).toBeDisabled()
    reply.answer(saved({ member_id: 'm2', invite_pending: false }))
    expect(await screen.findByText('Invite for Kai cancelled.')).toBeVisible()
    expect(action.setMemberEmailAction).toHaveBeenCalledWith(USER, {
      p_group_id: GROUP,
      p_member_id: 'm2',
      p_email: null,
      p_request_id: expect.any(String),
    })
    // Focus moves in a passive effect, which React may flush in a task
    // after the commit that showed the message (#147).
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Change email for Kai' }),
      ).toHaveFocus(),
    )
  })

  it('the list’s live region stays mounted while empty', () => {
    renderIt()
    const regions = screen
      .getAllByRole('status')
      .filter((r) => r.getAttribute('aria-live') === 'polite')
    expect(regions.length).toBeGreaterThanOrEqual(2)
    for (const r of regions) {
      expect(r).toHaveAttribute('aria-atomic', 'true')
      expect(r).toHaveClass('empty:sr-only')
    }
  })
})

describe('one write per row (#127 review)', () => {
  it('while Cancel invite is out, the row’s other actions wait', async () => {
    const reply = held()
    action.setMemberEmailAction.mockReturnValue(reply.promise)
    renderIt()
    await userEvent.click(
      screen.getByRole('button', { name: 'Cancel invite for Kai' }),
    )
    for (const name of [
      'Rename Kai',
      'Remove Kai',
      'Change email for Kai',
      'Cancel invite for Kai',
    ]) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    // Other rows are untouched.
    expect(screen.getByRole('button', { name: 'Rename Alex' })).toBeEnabled()
    reply.answer(saved({ member_id: 'm2', invite_pending: false }))
    expect(await screen.findByText('Invite for Kai cancelled.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Rename Kai' })).toBeEnabled()
    expect(action.removeMemberAction).not.toHaveBeenCalled()
  })

  it('while Remove is out, the row’s email actions wait', async () => {
    const reply = held()
    action.removeMemberAction.mockReturnValue(reply.promise)
    renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Kai' }))
    for (const name of [
      'Rename Kai',
      'Change email for Kai',
      'Cancel invite for Kai',
      'Remove Kai',
    ]) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    await userEvent.click(
      screen.getByRole('button', { name: 'Cancel invite for Kai' }),
    )
    expect(action.setMemberEmailAction).not.toHaveBeenCalled()
    reply.answer({
      status: 'rejected',
      code: 'BALANCE_NOT_ZERO',
      message: 'Their balance isn’t zero any more.',
    })
    expect(
      await screen.findByText('Their balance isn’t zero any more.'),
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Cancel invite for Kai' }),
    ).toBeEnabled()
  })
})

describe('a pending rename (#127 review, round 2)', () => {
  it('can’t be dismissed or resubmitted, and its row waits', async () => {
    const reply = held()
    action.renameMemberAction.mockReturnValue(reply.promise)
    renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Rename Kai' }))
    const field = screen.getByLabelText('New name for Kai')
    await userEvent.clear(field)
    await userEvent.type(field, 'Kai Lee{Enter}')
    expect(field).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    // Escape doesn't close it: the email and remove actions stay hidden.
    await userEvent.keyboard('{Escape}')
    expect(screen.getByLabelText('New name for Kai')).toBeVisible()
    for (const name of [
      'Change email for Kai',
      'Cancel invite for Kai',
      'Remove Kai',
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    await userEvent.keyboard('{Enter}')
    expect(action.renameMemberAction).toHaveBeenCalledTimes(1)
    // Its refusal lands on the form it belongs to.
    reply.answer(
      refused(
        'DUPLICATE_NAME',
        'Someone in this group already has that name.',
        'name',
      ),
    )
    expect(
      await screen.findByText('Someone in this group already has that name.'),
    ).toBeVisible()
    expect(screen.getByLabelText('New name for Kai')).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByLabelText('New name for Kai')).toBeNull()
    expect(screen.getByRole('button', { name: 'Rename Kai' })).toHaveFocus()
  })

  it('a saved rename closes the form', async () => {
    action.renameMemberAction.mockResolvedValue(saved({ member_id: 'm2' }))
    renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Rename Kai' }))
    await userEvent.type(screen.getByLabelText('New name for Kai'), 'x{Enter}')
    await screen.findByRole('button', { name: 'Rename Kai' })
    expect(screen.queryByLabelText('New name for Kai')).toBeNull()
  })
})

describe('one current message (#127 review)', () => {
  it('a row change supersedes the add form’s "Invite pending"', async () => {
    action.addMemberAction.mockResolvedValue(
      saved({ member_id: 'm9', restored: false }),
    )
    action.setMemberEmailAction.mockResolvedValue(
      saved({ member_id: 'm2', invite_pending: false }),
    )
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Mia')
    await userEvent.type(
      screen.getByLabelText('Email (optional)'),
      'mia@example.com{Enter}',
    )
    const form = screen.getByRole('form', { name: 'Add a member' })
    const formStatus = within(form).getByRole('status')
    expect(await within(form).findByText(/Mia added/)).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: 'Cancel invite for Kai' }),
    )
    expect(await screen.findByText('Invite for Kai cancelled.')).toBeVisible()
    expect(formStatus).toBeEmptyDOMElement()
    expect(screen.queryByText(/Invite pending: they join/)).toBeNull()
  })
})

describe('form-level alerts (#127 review)', () => {
  it('are exposed while empty, and the same node then carries the message', async () => {
    action.setMemberEmailAction.mockResolvedValue(
      refused('MEMBER_LINKED', 'That member is already linked to an account.'),
    )
    renderIt()
    const kai = screen
      .getByRole('button', { name: 'Cancel invite for Kai' })
      .closest('li')!
    const alerts = within(kai).getAllByRole('alert')
    expect(alerts.length).toBeGreaterThan(0)
    for (const a of alerts) {
      expect(a).toBeEmptyDOMElement()
      expect(a).toHaveClass('empty:sr-only')
      expect(a).not.toHaveClass('empty:hidden')
    }
    await userEvent.click(
      screen.getByRole('button', { name: 'Cancel invite for Kai' }),
    )
    await screen.findByText('That member is already linked to an account.')
    expect(
      alerts.some((a) =>
        a.textContent?.includes('That member is already linked'),
      ),
    ).toBe(true)
  })
})

describe('adding a member with an email', () => {
  it('is optional: blank adds by name only', async () => {
    action.addMemberAction.mockResolvedValue(
      saved({ member_id: 'm9', restored: false }),
    )
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Robin B{Enter}')
    expect(action.addMemberAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_name: 'Robin B', p_email: null }),
    )
    expect(await screen.findByText('Robin B added.')).toBeVisible()
  })

  it('sends it normalized, says the invite is pending, then clears it', async () => {
    action.addMemberAction.mockResolvedValue(
      saved({ member_id: 'm9', restored: false }),
    )
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Mia')
    const email = screen.getByLabelText('Email (optional)')
    await userEvent.type(email, 'Mia@Example.com{Enter}')
    expect(action.addMemberAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_name: 'Mia', p_email: 'mia@example.com' }),
    )
    expect(
      await screen.findByText(
        'Mia added. Invite pending: they join when they sign in with that email.',
      ),
    ).toBeVisible()
    expect(email).toHaveValue('')
  })

  it('checks the email before sending and focuses it', async () => {
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Mia')
    const email = screen.getByLabelText('Email (optional)')
    await userEvent.type(email, 'mia@{Enter}')
    expect(email).toHaveFocus()
    expect(email).toHaveAccessibleDescription(
      expect.stringContaining('Enter an email address like name@example.com.'),
    )
    expect(action.addMemberAction).not.toHaveBeenCalled()
  })

  it('a missing name wins focus over a bad email; both are shown', async () => {
    renderIt()
    await userEvent.type(screen.getByLabelText('Email (optional)'), 'x{Enter}')
    expect(screen.getByLabelText('Name')).toHaveFocus()
    expect(screen.getByLabelText('Name')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByLabelText('Email (optional)')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })

  it('an email refusal from the RPC focuses the email field', async () => {
    action.addMemberAction.mockResolvedValue(
      refused(
        'DUPLICATE_EMAIL',
        'Someone in this group already has that email.',
        'email',
      ),
    )
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Mia')
    const email = screen.getByLabelText('Email (optional)')
    await userEvent.type(email, 'kai@example.com{Enter}')
    expect(
      await screen.findByText('Someone in this group already has that email.'),
    ).toBeVisible()
    expect(email).toHaveFocus()
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid')
  })

  it('freezes the email field while it saves', async () => {
    const reply = held()
    action.addMemberAction.mockReturnValue(reply.promise)
    renderIt()
    await userEvent.type(screen.getByLabelText('Name'), 'Mia')
    const email = screen.getByLabelText('Email (optional)')
    await userEvent.type(email, 'mia@example.com{Enter}')
    expect(email).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled()
    reply.answer(saved({ member_id: 'm9', restored: false }))
    expect(await screen.findByText(/Mia added/)).toBeVisible()
  })
})

describe('a guest owner', () => {
  it('gets a sign-up link, and no email field or row actions', () => {
    renderIt(true)
    expect(screen.queryByLabelText('Email (optional)')).toBeNull()
    expect(
      screen.getByRole('link', { name: 'Sign up to add members by email' }),
    ).toHaveAttribute('href', '/sign-up')
    expect(screen.queryByRole('button', { name: /email for/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Cancel invite/ })).toBeNull()
  })

  it('adds by name with a null email', async () => {
    action.addMemberAction.mockResolvedValue(
      saved({ member_id: 'm9', restored: false }),
    )
    renderIt(true)
    await userEvent.type(screen.getByLabelText('Name'), 'Mia{Enter}')
    expect(action.addMemberAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_email: null }),
    )
  })
})
