import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { EntryContext, SaveOutcome } from '@/lib/expenses/types'
import { ExpenseEntryProvider } from './entry-provider'
import { ExpenseSheet } from './expense-sheet'

const nav = vi.hoisted(() => ({ search: 'add=expense' }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/groups/g1',
  useSearchParams: () => new URLSearchParams(nav.search),
}))
const action = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<SaveOutcome>>(),
)
vi.mock('@/app/groups/[id]/expense-actions', () => ({
  saveExpenseAction: (...a: unknown[]) => action(...a),
}))

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ALEX, BEN, CARA] = [id(1), id(2), id(3)]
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
  categories: [{ id: id(100), name: 'Other' }],
  splitTypes: ['equal', 'exact', 'percentage', 'shares'],
}

function Page({ context = ctx }: { context?: EntryContext }) {
  return (
    <ExpenseEntryProvider ctx={context} knownExpenseIds={[]} ledgerRevision="0">
      <ExpenseSheet />
    </ExpenseEntryProvider>
  )
}

async function start(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Amount'), '100')
  await user.type(screen.getByLabelText('Description'), 'Dinner')
  await user.click(screen.getByText(/^Details:/))
}
const field = (name: string) =>
  screen.getByRole('textbox', {
    name: new RegExp(`^${name} (amount|percentage|shares)$`),
  })
const methods = () => screen.getByRole('radiogroup', { name: 'Split method' })

beforeEach(() => {
  action.mockReset()
  localStorage.clear()
})

const storeUnconfirmed = (args: Record<string, unknown>) =>
  localStorage.setItem(
    `expense-splitter:unconfirmed:${ctx.userId}:${ctx.groupId}:${args.p_request_id}`,
    JSON.stringify({ userId: ctx.userId, args, sentAt: 'x' }),
  )
const storedSplit = {
  p_group_id: ctx.groupId,
  p_request_id: id(77),
  p_amount_minor: '10000',
  p_currency: 'USD',
  p_payer_member_id: BEN,
  p_participant_ids: [ALEX, BEN, CARA],
  p_occurred_on: '2026-12-14',
  p_category_id: id(100),
  p_description: 'Izakaya',
  p_notes: null,
  p_split_type: 'shares',
  p_split_values: ['2', '1', '1'],
}

describe('split method (#10)', () => {
  it('is not offered until the group takes split types', async () => {
    const user = userEvent.setup()
    render(<Page context={{ ...ctx, splitTypes: ['equal'] }} />)
    await start(user)
    expect(
      screen.queryByRole('button', { name: /split equally/i }),
    ).not.toBeInTheDocument()
  })

  it('"Split equally ▾" discloses a radio group; arrows change the method', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    const toggle = screen.getByRole('button', { name: 'Split equally' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const equally = within(methods()).getByRole('radio', { name: 'Equally' })
    expect(equally).toBeChecked()
    equally.focus()
    await user.keyboard('{ArrowRight}')
    expect(
      within(methods()).getByRole('radio', { name: 'Exact amounts' }),
    ).toBeChecked()
    expect(
      screen.getByRole('button', { name: 'Split by exact amounts' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/^Details:/)).toHaveTextContent(
      'split by exact amounts',
    )
  })

  it('percentages: live readout, a blocking message tied to the inputs, then a save', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Split equally' }))
    await user.click(
      within(methods()).getByRole('radio', { name: 'Percentages' }),
    )
    const alex = field('Alex')
    expect(alex).toHaveValue('33.34')
    expect(screen.getByText('100% of 100% · all allocated')).toBeInTheDocument()

    await user.clear(alex)
    await user.type(alex, '28.34')
    expect(screen.getByText('95% of 100% · 5% left')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(action).not.toHaveBeenCalled()
    const message = screen.getByText(
      'Percentages must add up to 100%. Currently: 95%.',
    )
    expect(alex).toHaveFocus()
    expect(alex).toHaveAttribute('aria-invalid', 'true')
    expect(alex.getAttribute('aria-describedby')).toContain(message.id)

    await user.clear(alex)
    await user.type(alex, '33.34')
    action.mockResolvedValue({ status: 'unknown' })
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(action.mock.calls[0][1]).toMatchObject({
      p_participant_ids: [ALEX, BEN, CARA],
      p_split_type: 'percentage',
      p_split_values: ['33.34', '33.33', '33.33'],
    })
  })

  it('shares: a bad value gets its own message; 0 shares is a $0.00 share', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Split equally' }))
    await user.click(within(methods()).getByRole('radio', { name: 'Shares' }))
    const ben = field('Ben')
    await user.clear(ben)
    await user.type(ben, '0')
    expect(screen.getByText('2 shares in total')).toBeInTheDocument()
    const preview = screen.getByRole('region', { name: 'Split preview' })
    expect(within(preview).getByText('Ben').nextSibling).toHaveTextContent(
      '$0.00',
    )
    await user.clear(field('Cara'))
    await user.type(field('Cara'), '1.5')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    const cara = field('Cara')
    const own = screen.getByText('Use a whole number of shares from 0 to 1000.')
    expect(cara.getAttribute('aria-describedby')).toContain(own.id)
    expect(action).not.toHaveBeenCalled()
  })

  it('a failed save opens the method panel and focuses the first INVALID input only', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    const toggle = screen.getByRole('button', { name: 'Split equally' })
    await user.click(toggle)
    await user.click(within(methods()).getByRole('radio', { name: 'Shares' }))
    await user.clear(field('Cara'))
    await user.type(field('Cara'), '1.5')
    // Collapse it again, then save.
    await user.click(screen.getByRole('button', { name: 'Split by shares' }))
    expect(screen.queryByRole('textbox', { name: 'Cara shares' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(
      screen.getByRole('button', { name: 'Split by shares' }),
    ).toHaveAttribute('aria-expanded', 'true')
    expect(field('Cara')).toHaveFocus()
    expect(field('Cara')).toHaveAttribute('aria-invalid', 'true')
    expect(field('Alex')).not.toHaveAttribute('aria-invalid', 'true')
    expect(field('Ben')).not.toHaveAttribute('aria-invalid', 'true')
  })

  it("a percentage over 100 is that input's own error: message and focus on it", async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Split equally' }))
    await user.click(
      within(methods()).getByRole('radio', { name: 'Percentages' }),
    )
    await user.clear(field('Alex'))
    await user.type(field('Alex'), '0')
    await user.clear(field('Ben'))
    await user.type(field('Ben'), '100.01')
    await user.clear(field('Cara'))
    await user.type(field('Cara'), '0')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(action).not.toHaveBeenCalled()
    const own = screen.getByText(
      'Use a percentage from 0 to 100, like 33.33 (at most 2 decimals).',
    )
    expect(field('Ben')).toHaveFocus()
    expect(field('Ben')).toHaveAttribute('aria-invalid', 'true')
    expect(field('Ben').getAttribute('aria-describedby')).toContain(own.id)
    expect(field('Alex')).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText('Give at least one person a share.')).toBeNull()
  })

  it('changing the amount or the participants clears a stale split message', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Split equally' }))
    await user.click(
      within(methods()).getByRole('radio', { name: 'Exact amounts' }),
    )
    // Prefilled for $100; the amount then moves to $90.
    const amount = screen.getByLabelText('Amount')
    await user.clear(amount)
    await user.type(amount, '90')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    const stale = 'Amounts must add up to $90.00. Currently: $100.00.'
    expect(screen.getByText(stale)).toBeInTheDocument()
    expect(field('Alex')).toHaveAttribute('aria-invalid', 'true')

    // Back to $100: the inputs are valid again, so nothing is marked.
    await user.clear(amount)
    await user.type(amount, '100')
    expect(screen.queryByText(stale)).toBeNull()
    for (const name of ['Alex', 'Ben', 'Cara']) {
      expect(field(name)).not.toHaveAttribute('aria-invalid', 'true')
    }

    // Same for a participant change.
    await user.clear(amount)
    await user.type(amount, '90')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(screen.getByText(stale)).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: /Cara/ }))
    expect(screen.queryByText(stale)).toBeNull()
    expect(field('Alex')).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('a stored split with an unreadable value is not restored (it would throw)', () => {
    storeUnconfirmed({ ...storedSplit, p_split_values: ['abc', '1', '1'] })
    render(<Page />)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    storeUnconfirmed({
      ...storedSplit,
      p_request_id: id(78),
      p_split_type: 'percentage',
      p_split_values: ['50', '45', '0'],
    })
    render(<Page />)
    expect(screen.queryAllByRole('button', { name: 'Try again' })).toHaveLength(
      0,
    )
  })

  it('a restored split keeps a since-removed payer and participant, marked, until edited', async () => {
    storeUnconfirmed(storedSplit)
    const removed = {
      ...ctx,
      members: ctx.members.map((m) =>
        m.id === BEN ? { ...m, active: false } : m,
      ),
    }
    const user = userEvent.setup()
    render(<Page context={removed} />)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    await user.click(screen.getByText(/^Details:/))
    // Ben stays the payer and a participant, shown as removed.
    expect(screen.getByText(/^Details:/)).toHaveTextContent('Ben paid')
    // Counted against everyone listed, Ben included: never "3 of 2".
    expect(screen.getByText(/^Details:/)).toHaveTextContent('3 of 3')
    expect(screen.getByText('3 of 3 selected')).toBeInTheDocument()
    expect(
      screen.getByRole('radio', { name: 'Ben (no longer in the group)' }),
    ).toBeChecked()
    expect(
      screen.getByRole('checkbox', { name: 'Ben (no longer in the group)' }),
    ).toBeChecked()
    expect(field('Ben')).toHaveValue('1')
    // An untouched retry sends exactly what was stored.
    action.mockResolvedValueOnce({ status: 'unknown' })
    await user.click(retry)
    expect(action.mock.calls[0][1]).toEqual(storedSplit)
  })

  it('exact: $0 allowed; the readout counts down to the total', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Split equally' }))
    await user.click(
      within(methods()).getByRole('radio', { name: 'Exact amounts' }),
    )
    for (const [name, v] of [
      ['Alex', '0'],
      ['Ben', '60'],
      ['Cara', '30'],
    ]) {
      await user.clear(field(name))
      await user.type(field(name), v)
    }
    expect(
      screen.getByText('Allocated $90.00 of $100.00 · $10.00 left'),
    ).toBeInTheDocument()
    await user.clear(field('Cara'))
    await user.type(field('Cara'), '40')
    action.mockResolvedValue({ status: 'unknown' })
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(action.mock.calls[0][1]).toMatchObject({
      p_split_type: 'exact',
      p_split_values: ['0', '6000', '4000'],
    })
  })
})
