import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { GroupCategory } from '@/lib/dashboard/categories'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}))

const action = {
  createCategoryAction: vi.fn(),
  deleteCategoryAction: vi.fn(),
}
vi.mock('../../manage-actions', () => action)

const { CategoriesManager } = await import('./categories-manager')

const USER = 'u1'
const GROUP = '00000000-0000-4000-8000-000000000800'
const TAXI = '00000000-0000-4000-8000-000000000077'
const GEAR = '00000000-0000-4000-8000-000000000078'

const builtIn = (name: string, i: number): GroupCategory => ({
  id: `00000000-0000-4000-8000-00000000010${i}`,
  name,
  icon: 'ellipsis',
  own: false,
})
const categories: GroupCategory[] = [
  builtIn('Food & Drink', 1),
  builtIn('Other', 2),
  { id: GEAR, name: 'Gear', icon: 'shopping-bag', own: true },
  { id: TAXI, name: 'Taxi', icon: 'car', own: true },
]
const props = {
  userId: USER,
  groupId: GROUP,
  ledgerRevision: '17',
  categories,
  counts: { [TAXI]: 3 },
}

const saved = (extra = {}) => ({
  status: 'saved',
  result: { group_id: GROUP, replayed: false, ledger_revision: '18', ...extra },
})

beforeAll(() => {
  // jsdom has no showModal.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('CategoriesManager: the list', () => {
  it('lists the group’s own with their counts; only those can be deleted', () => {
    render(<CategoriesManager {...props} />)
    const own = screen.getByRole('list', {
      name: 'Categories added by this group',
    })
    const rows = within(own).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Gear.*No expenses/),
      expect.stringMatching(/^Taxi.*3 expenses/),
    ])
    expect(screen.getByRole('button', { name: 'Delete Taxi' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Delete Other/ })).toBeNull()
    expect(screen.getByText('2 of 50 added')).toBeVisible()
    const builtIns = screen.getByRole('list', { name: 'Built-in categories' })
    expect(within(builtIns).getAllByRole('listitem')).toHaveLength(2)
  })

  it('its live region is there and exposed before the first message', () => {
    render(<CategoriesManager {...props} />)
    const region = within(
      screen.getByRole('region', { name: 'Categories' }),
    ).getByRole('status')
    expect(region).toBeEmptyDOMElement()
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveAttribute('aria-atomic', 'true')
    // Not display:none while empty (a hidden region can miss its first
    // message): visually hidden instead.
    expect(region).not.toHaveClass('empty:hidden')
    expect(region).toHaveClass('empty:sr-only')
  })

  it('says when the group has added none', () => {
    render(
      <CategoriesManager
        {...props}
        categories={categories.filter((c) => !c.own)}
      />,
    )
    expect(screen.getByText('This group hasn’t added any yet.')).toBeVisible()
  })
})

describe('CategoriesManager: adding', () => {
  it('checks the name first, focusing it, without calling', async () => {
    render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    expect(name).toHaveFocus()
    expect(name).toHaveAccessibleDescription(/Enter a name\./)
    await userEvent.type(name, 'x'.repeat(41))
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    expect(name).toHaveAccessibleDescription(/Keep the name to 40 characters\./)
    expect(action.createCategoryAction).not.toHaveBeenCalled()
  })

  it('creates with the chosen icon, announces it, clears and refreshes', async () => {
    action.createCategoryAction.mockResolvedValue(saved({ category_id: GEAR }))
    render(<CategoriesManager {...props} />)
    const name = screen.getByRole('textbox', { name: 'Name' })
    await userEvent.type(name, '  Ski pass ')
    await userEvent.click(screen.getByRole('radio', { name: 'Ticket' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    expect(action.createCategoryAction).toHaveBeenCalledWith(USER, {
      p_group_id: GROUP,
      p_request_id: expect.any(String),
      p_name: 'Ski pass',
      p_icon: 'ticket',
    })
    expect(await screen.findByText('Added “Ski pass”.')).toBeVisible()
    expect(name).toHaveValue('')
    expect(name).toHaveFocus()
    expect(refresh).toHaveBeenCalled()
  })

  it('names every icon, with Dots picked to start', () => {
    render(<CategoriesManager {...props} />)
    const group = screen.getByRole('group', { name: 'Icon' })
    expect(within(group).getAllByRole('radio')).toHaveLength(9)
    expect(within(group).getByRole('radio', { name: 'Dots' })).toBeChecked()
  })

  it('a duplicate is a name error, focused', async () => {
    action.createCategoryAction.mockResolvedValue({
      status: 'rejected',
      code: 'DUPLICATE_NAME',
      field: 'name',
      message: 'This group already has a category with that name.',
    })
    render(<CategoriesManager {...props} />)
    const name = screen.getByRole('textbox', { name: 'Name' })
    await userEvent.type(name, 'taxi')
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(name).toHaveFocus())
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription(
      /This group already has a category with that name\./,
    )
  })

  it('an icon refusal focuses the chosen icon, which carries the error', async () => {
    action.createCategoryAction.mockResolvedValue({
      status: 'rejected',
      code: 'ICON_INVALID',
      field: 'icon',
      message: 'Choose an icon.',
    })
    render(<CategoriesManager {...props} />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'X')
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    const dots = screen.getByRole('radio', { name: 'Dots' })
    await waitFor(() => expect(dots).toHaveFocus())
    expect(dots).toHaveAccessibleDescription('Choose an icon.')
    expect(screen.getByRole('group', { name: 'Icon' })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })

  it('at 50 the form is off and says why', () => {
    const many: GroupCategory[] = Array.from({ length: 50 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      name: `C${i}`,
      icon: 'zap',
      own: true,
    }))
    render(<CategoriesManager {...props} categories={many} counts={{}} />)
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add category' })).toBeDisabled()
    expect(
      screen.getByText(
        'This group has 50 categories of its own, the most allowed. Delete one to add another.',
      ),
    ).toBeVisible()
  })

  it('the limit reached meanwhile: off until a fresh revision has room (49→50→49)', async () => {
    const own = (n: number): GroupCategory[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        name: `C${i}`,
        icon: 'zap',
        own: true,
      }))
    action.createCategoryAction.mockResolvedValue({
      status: 'rejected',
      code: 'CATEGORY_LIMIT',
      message:
        'This group has 50 custom categories, the most allowed. Delete one first.',
    })
    const { rerender } = render(
      <CategoriesManager {...props} categories={own(49)} counts={{}} />,
    )
    const name = screen.getByRole('textbox', { name: 'Name' })
    await userEvent.type(name, 'X')
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/50 custom/)
    expect(refresh).toHaveBeenCalled()
    // Still the old snapshot (49): no second try against a full group.
    expect(name).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add category' })).toBeDisabled()
    // The refresh shows 50 at a new revision: full.
    rerender(
      <CategoriesManager
        {...props}
        ledgerRevision="18"
        categories={own(50)}
        counts={{}}
      />,
    )
    expect(name).toBeDisabled()
    // Someone deletes one (49 again, newer revision): room again, and the
    // old refusal no longer shows.
    rerender(
      <CategoriesManager
        {...props}
        ledgerRevision="19"
        categories={own(49)}
        counts={{}}
      />,
    )
    expect(name).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Add category' })).toBeEnabled()
    expect(screen.getByRole('alert')).toBeEmptyDOMElement()
  })
})

describe('CategoriesManager: deleting', () => {
  it('confirms with how many expenses move, sends the revision shown, then says so', async () => {
    action.deleteCategoryAction.mockResolvedValue(
      saved({ category_id: TAXI, deleted: true, moved_count: '3' }),
    )
    render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete “Taxi”?' })
    expect(dialog).toHaveAccessibleDescription(
      'Its 3 expenses will move to Other. This can’t be undone.',
    )
    // Cancel's autofocus is showModal's (a browser's, not jsdom's): e2e.
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete category' }),
    )
    expect(action.deleteCategoryAction).toHaveBeenCalledWith(USER, {
      p_group_id: GROUP,
      p_request_id: expect.any(String),
      p_category_id: TAXI,
      p_expected_revision: '17',
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByText('Deleted “Taxi”. 3 expenses moved to Other.'),
    ).toHaveFocus()
    expect(refresh).toHaveBeenCalled()
  })

  it('an unused one says nothing moves', async () => {
    render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete Gear' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      'No expenses use it. This can’t be undone.',
    )
  })

  it('on a stale revision, closes the confirm and asks for a new one', async () => {
    action.deleteCategoryAction.mockResolvedValue({
      status: 'rejected',
      code: 'STALE_REVISION',
      message: 'The group changed since you opened this.',
    })
    render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete category' }),
    )
    expect(refresh).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByText(/^The group changed since you opened the confirmation/),
    ).toHaveFocus()
  })

  it('a change while open closes it; the next confirm has the new count and revision', async () => {
    action.deleteCategoryAction.mockResolvedValue(
      saved({ category_id: TAXI, deleted: true, moved_count: '4' }),
    )
    const { rerender } = render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    rerender(
      <CategoriesManager
        {...props}
        ledgerRevision="18"
        counts={{ [TAXI]: 4 }}
      />,
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(action.deleteCategoryAction).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      /^Its 4 expenses/,
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete category' }),
    )
    expect(action.deleteCategoryAction).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ p_expected_revision: '18' }),
    )
  })

  it('while a delete is pending, neither Cancel nor Escape dismisses it', async () => {
    let answer: (v: unknown) => void = () => {}
    action.deleteCategoryAction.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )
    render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete “Taxi”?' })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete category' }),
    )
    expect(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    ).toBeDisabled()
    // Escape fires a cancelable "cancel" on a modal dialog.
    const escape = new Event('cancel', { cancelable: true })
    fireEvent(dialog, escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Delete “Taxi”?' })).toBeVisible()

    answer(saved({ category_id: TAXI, deleted: true, moved_count: '3' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByText('Deleted “Taxi”. 3 expenses moved to Other.'),
    ).toHaveFocus()
    // Once answered, Escape works again on the next confirm.
    await userEvent.click(screen.getByRole('button', { name: 'Delete Gear' }))
    const next = new Event('cancel', { cancelable: true })
    fireEvent(screen.getByRole('dialog'), next)
    expect(next.defaultPrevented).toBe(false)
  })

  it('a revision change while a delete is pending neither closes it nor lets another open', async () => {
    let answer: (v: unknown) => void = () => {}
    action.deleteCategoryAction.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )
    const { rerender } = render(<CategoriesManager {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete Taxi' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete category' }),
    )
    // Someone else's change refreshes the page mid-flight.
    rerender(<CategoriesManager {...props} ledgerRevision="18" />)
    expect(screen.getByRole('dialog', { name: 'Delete “Taxi”?' })).toBeVisible()
    // A modal dialog makes the rows inert; even so, no second confirm.
    await userEvent.click(screen.getByRole('button', { name: 'Delete Gear' }))
    expect(screen.getByRole('dialog', { name: 'Delete “Taxi”?' })).toBeVisible()
    expect(action.deleteCategoryAction).toHaveBeenCalledTimes(1)

    answer(saved({ category_id: TAXI, deleted: true, moved_count: '3' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByText('Deleted “Taxi”. 3 expenses moved to Other.'),
    ).toHaveFocus()
  })
})
