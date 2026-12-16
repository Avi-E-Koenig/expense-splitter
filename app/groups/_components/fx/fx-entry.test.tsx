import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FxPairResult } from '@/app/groups/[id]/fx-actions'
import type { EntryContext, SaveOutcome } from '@/lib/expenses/types'
import type { SettleContext, SettleOutcome } from '@/lib/settlements/types'
import { ExpenseEntryProvider } from '../add-expense/entry-provider'
import { SaveNotice } from '../add-expense/entry-status'
import { ExpenseSheet } from '../add-expense/expense-sheet'
import { SettleProvider } from '../settle/settle-provider'
import { SettleSheet } from '../settle/settle-sheet'
import { PendingSettlements, SettleNotice } from '../settle/settle-status'

// #12's entry UI: the currency picker, the rate preview (fx_pair through
// readFxPairAction, stubbed here), the manual rate, the outdated warning
// and the new refusals, on both write forms.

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
const save = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<SaveOutcome>>(),
)
const settle = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<SettleOutcome>>(),
)
const fx = vi.hoisted(() =>
  vi.fn<(from: string, to: string) => Promise<FxPairResult>>(),
)
vi.mock('@/app/groups/[id]/expense-actions', () => ({
  saveExpenseAction: (...a: unknown[]) => save(...a),
}))
vi.mock('@/app/groups/[id]/settle-actions', () => ({
  recordSettlementAction: (...a: unknown[]) => settle(...a),
}))
vi.mock('@/app/groups/[id]/fx-actions', () => ({
  readFxPairAction: (from: string, to: string) => fx(from, to),
}))

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ALEX = id(1)
const BEN = id(2)
const HOUR = 3_600_000

/** fx_pair's answer, `age` ms after the provider's update. */
const pair = (rate: string, age = HOUR): FxPairResult => {
  const updated = Date.now() - age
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

const entryCtx: EntryContext = {
  userId: id(900),
  groupId: id(800),
  currency: 'USD',
  meId: ALEX,
  today: '2026-12-15',
  members: [
    { id: ALEX, name: 'Alex', order: 0, active: true },
    { id: BEN, name: 'Ben', order: 1, active: true },
  ],
  categories: [{ id: id(100), name: 'Other' }],
}

const savedJpy = (group: string): SaveOutcome => ({
  status: 'saved',
  result: {
    expense_id: id(50),
    replayed: false,
    ledger_revision: '1',
    currency: 'JPY',
    amount_minor: '2400',
    group_amount_minor: group,
    fx_rate: '0.0067',
    fx_source: 'market',
    fx_provider_ts: new Date().toISOString(),
    fx_stale_at_save: false,
    shares: [
      { member_id: ALEX, share_minor: '1200', owed_minor: '804' },
      { member_id: BEN, share_minor: '1200', owed_minor: '804' },
    ],
  },
})

function ExpensePage() {
  return (
    <ExpenseEntryProvider
      ctx={entryCtx}
      knownExpenseIds={[]}
      ledgerRevision="0"
    >
      <SaveNotice />
      <ExpenseSheet />
    </ExpenseEntryProvider>
  )
}

const currency = () => screen.getByRole('combobox', { name: /^Currency:/ })
const rateInput = () => screen.getByLabelText(/^Exchange rate/)

async function jpyExpense(user: ReturnType<typeof userEvent.setup>) {
  render(<ExpensePage />)
  await user.type(screen.getByLabelText('Amount'), '2400')
  await user.type(screen.getByLabelText('Description'), 'Ramen')
  await user.selectOptions(currency(), 'JPY')
}

beforeEach(() => {
  nav.search = 'add=expense'
  save.mockReset()
  settle.mockReset()
  fx.mockReset()
  fx.mockResolvedValue(pair('0.0067'))
  localStorage.clear()
})

describe('add expense in another currency', () => {
  it('names the currency for screen readers and reads no rate for the group’s', () => {
    render(<ExpensePage />)
    expect(currency()).toHaveAccessibleName('Currency: US Dollar')
    expect(
      within(currency()).getByRole('option', { name: 'JPY, Japanese Yen' }),
    ).toBeInTheDocument()
    expect(fx).not.toHaveBeenCalled()
  })

  it('previews the converted amount, the rate and its freshness, then saves at it', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    expect(fx).toHaveBeenCalledWith('JPY', 'USD')
    expect(await screen.findByText('≈ $16.08')).toBeInTheDocument()
    expect(screen.getByText('1 JPY = 0.0067 USD')).toBeInTheDocument()
    expect(
      screen.getByText('1 Japanese Yen equals 0.0067 US Dollar'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Market rate, updated 1 hour ago'),
    ).toBeInTheDocument()
    // The amount field names what it comes to.
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /≈ \$16\.08/,
    )
    // Shares are in yen.
    expect(screen.getAllByText('¥1,200')).toHaveLength(2)

    save.mockResolvedValue(savedJpy('1608'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    const args = save.mock.calls[0]![1] as Record<string, unknown>
    expect(args).toMatchObject({ p_currency: 'JPY', p_amount_minor: '2400' })
    expect(args).not.toHaveProperty('p_manual_rate')
    // The notice, and the live region repeating it.
    expect(
      await screen.findAllByText('Saved Ramen, ¥2,400 (≈ $16.08).'),
    ).toHaveLength(2)
    expect(screen.queryByText(/Saved at the current rate/)).toBeNull()
  })

  it('announces when the save used another rate than the preview', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    await screen.findByText('≈ $16.08')
    save.mockResolvedValue(savedJpy('1610'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(
      await screen.findByText(
        'Saved at the current rate: $16.10 (the preview said $16.08).',
      ),
    ).toBeInTheDocument()
  })

  it('warns about an outdated rate and still saves', async () => {
    fx.mockResolvedValue(pair('0.0067', 5 * 24 * HOUR))
    const user = userEvent.setup()
    await jpyExpense(user)
    expect(
      await screen.findByText(
        'Outdated: market rate from 5 days ago. You can still save: it will be marked outdated.',
      ),
    ).toBeInTheDocument()
    save.mockResolvedValue(savedJpy('1608'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  })

  it('requires a rate when there is no market one, and focuses it', async () => {
    fx.mockResolvedValue({ status: 'ok', pair: null })
    const user = userEvent.setup()
    await jpyExpense(user)
    await waitFor(() =>
      expect(rateInput()).toHaveAttribute('aria-required', 'true'),
    )
    expect(screen.queryByRole('button', { name: 'Edit rate' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(save).not.toHaveBeenCalled()
    expect(rateInput()).toHaveFocus()
    expect(rateInput()).toHaveAccessibleDescription(
      /There is no market rate for this currency/,
    )

    await user.type(rateInput(), '0.00700')
    expect(screen.getByText('Manual rate')).toBeInTheDocument()
    expect(screen.getByText('≈ $16.80')).toBeInTheDocument()
    save.mockResolvedValue(savedJpy('1680'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0]![1]).toMatchObject({ p_manual_rate: '0.007' })
  })

  it('"Edit rate" overrides the market, with a warning far from it', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    await screen.findByText('≈ $16.08')
    const edit = screen.getByRole('button', { name: 'Edit rate' })
    expect(edit).toHaveAttribute('aria-expanded', 'false')
    await user.click(edit)
    expect(rateInput()).toBeVisible()
    await user.type(rateInput(), '1')
    expect(rateInput()).toHaveAccessibleDescription(
      /far from the market rate \(1 JPY = 0\.0067 USD\)/,
    )
    // A warning, not a block.
    save.mockResolvedValue(savedJpy('240000'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0]![1]).toMatchObject({ p_manual_rate: '1' })
  })

  it('back to the market rate drops the typed one', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    await screen.findByText('≈ $16.08')
    await user.click(screen.getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '0.007')
    await user.click(
      screen.getByRole('button', { name: 'Use the market rate' }),
    )
    expect(screen.getByText('≈ $16.08')).toBeInTheDocument()
    expect(screen.queryByText('Manual rate')).toBeNull()
  })

  it('a typed rate the client can’t read is refused before sending', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    await user.click(screen.getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '.5')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(save).not.toHaveBeenCalled()
    expect(rateInput()).toHaveFocus()
    expect(rateInput()).toHaveAccessibleDescription(/like 0\.0067/)
  })

  it('a server refusal of the rate focuses the rate field', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    await screen.findByText('≈ $16.08')
    save.mockResolvedValue({
      status: 'rejected',
      code: 'FX_RATE_REQUIRED',
      field: 'rate',
      message:
        'There is no market rate for this currency right now. Enter the rate you used.',
    })
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(rateInput()).toHaveFocus())
    expect(rateInput()).toHaveAccessibleDescription(/right now/)
  })

  it('a rate refusal after the sheet closed: "Fix it" reopens on the rate field', async () => {
    let resolve!: (o: SaveOutcome) => void
    save.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    const { rerender } = render(<ExpensePage />)
    await user.type(screen.getByLabelText('Amount'), '2400')
    await user.type(screen.getByLabelText('Description'), 'Ramen')
    await user.selectOptions(currency(), 'JPY')
    await screen.findByText('≈ $16.08')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    // #8's design: the sheet may close while the save is pending.
    await user.keyboard('{Escape}')
    expect(nav.replace).toHaveBeenCalled()
    nav.search = ''
    rerender(<ExpensePage />)
    expect(screen.queryByLabelText('Amount')).toBeNull()
    await act(async () =>
      resolve({
        status: 'rejected',
        code: 'FX_RATE_REQUIRED',
        field: 'rate',
        message:
          'There is no market rate for this currency right now. Enter the rate you used.',
      }),
    )
    await user.click(await screen.findByRole('button', { name: 'Fix it' }))
    expect(nav.push).toHaveBeenCalled()
    nav.search = 'add=expense'
    rerender(<ExpensePage />)
    await waitFor(() => expect(rateInput()).toHaveFocus())
    expect(rateInput()).toHaveAccessibleDescription(/right now/)
  })

  it('a currency change drops the rate typed for the old one', async () => {
    const user = userEvent.setup()
    await jpyExpense(user)
    await user.click(screen.getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '0.007')
    fx.mockResolvedValue(pair('1.1'))
    await user.selectOptions(currency(), 'EUR')
    expect(fx).toHaveBeenLastCalledWith('EUR', 'USD')
    expect(await screen.findByText('1 EUR = 1.1 USD')).toBeInTheDocument()
    expect(screen.queryByText('Manual rate')).toBeNull()
  })
})

// You owe Alex $30.00 (USD group).
const settleCtx: SettleContext = {
  userId: id(900),
  groupId: id(800),
  currency: 'USD',
  meId: BEN,
  today: '2026-12-15',
  members: [
    { id: ALEX, name: 'Alex', order: 0, removed: false, net: 3000n },
    { id: BEN, name: 'Ben', order: 1, removed: false, net: -3000n },
  ],
}

function SettlePage({ ctx = settleCtx }: { ctx?: SettleContext }) {
  return (
    <SettleProvider ctx={ctx} knownSettlementIds={[]} ledgerRevision="0">
      <SettleNotice />
      <SettleSheet />
    </SettleProvider>
  )
}

describe('settle up in another currency', () => {
  beforeEach(() => {
    nav.search = `add=settlement&settleFrom=${BEN}&settleTo=${ALEX}`
    fx.mockResolvedValue(pair('1.1'))
  })

  it('previews the conversion and checks the cap once converted', async () => {
    const user = userEvent.setup()
    render(<SettlePage />)
    expect(screen.getByLabelText('Amount')).toHaveValue('30.00')
    await user.selectOptions(currency(), 'EUR')
    // No "in full" in another currency: the amount is cleared.
    expect(screen.getByLabelText('Amount')).toHaveValue('')
    expect(
      screen.getByText(
        'Up to $30.00 in USD, once converted. Paying in USD can settle it exactly.',
      ),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText('Amount'), '27.28')
    expect(await screen.findByText('≈ $30.01')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(settle).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Amount')).toHaveFocus()
    expect(
      screen.getByText(
        "That's about $30.01 at this rate: at most $30.00 can be settled.",
      ),
    ).toBeInTheDocument()
  })

  it('records a foreign payment with its typed rate', async () => {
    const user = userEvent.setup()
    render(<SettlePage />)
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '20')
    await user.click(await screen.findByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.25')
    settle.mockResolvedValue({
      status: 'saved',
      result: {
        settlement_id: id(60),
        replayed: false,
        ledger_revision: '5',
        currency: 'EUR',
        amount_minor: '2000',
        group_amount_minor: '2500',
        from_member: BEN,
        to_member: ALEX,
        from_net_minor: '-500',
        to_net_minor: '500',
        remaining_minor: '500',
        fx_rate: '1.25',
        fx_source: 'manual',
        fx_provider_ts: null,
        fx_stale_at_save: false,
      },
    })
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    expect(settle.mock.calls[0]![1]).toMatchObject({
      p_currency: 'EUR',
      p_amount_minor: '2000',
      p_manual_rate: '1.25',
    })
    expect(
      await screen.findAllByText(
        /Settlement recorded: you paid Alex €20\.00 \(about \$25\.00\)/,
      ),
    ).toHaveLength(2)
  })

  it('announces when the payment was recorded at another rate than the preview', async () => {
    const user = userEvent.setup()
    render(<SettlePage />)
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '20')
    await screen.findByText('≈ $22.00')
    settle.mockResolvedValue({
      status: 'saved',
      result: {
        settlement_id: id(61),
        replayed: false,
        ledger_revision: '5',
        currency: 'EUR',
        amount_minor: '2000',
        group_amount_minor: '2400',
        from_member: BEN,
        to_member: ALEX,
        from_net_minor: '-600',
        to_net_minor: '600',
        remaining_minor: '600',
        fx_rate: '1.2',
        fx_source: 'market',
        fx_provider_ts: new Date().toISOString(),
        fx_stale_at_save: false,
      },
    })
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    const note =
      'Recorded at the current rate: $24.00 (the preview said $22.00).'
    expect(
      await screen.findByText(note, { selector: 'p:not(.sr-only)' }),
    ).toBeInTheDocument()
    expect(
      document.querySelector('[aria-live="polite"].sr-only'),
    ).toHaveTextContent(note)
  })

  it('a pending foreign payment shows its own currency', async () => {
    const user = userEvent.setup()
    render(
      <SettleProvider
        ctx={settleCtx}
        knownSettlementIds={[]}
        ledgerRevision="0"
      >
        <PendingSettlements />
        <SettleSheet />
      </SettleProvider>,
    )
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '20')
    await screen.findByText('≈ $22.00')
    settle.mockReturnValue(new Promise(() => {}))
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(
      screen.getByRole('list', { name: 'Payments being recorded' }),
    ).toHaveTextContent('€20.00')
  })

  it('NO_PAYMENT_FITS points at the currency', async () => {
    const user = userEvent.setup()
    render(<SettlePage />)
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '1')
    await screen.findByText('≈ $1.10')
    settle.mockResolvedValue({
      status: 'rejected',
      code: 'NO_PAYMENT_FITS',
      field: 'currency',
      message:
        "No payment in EUR fits this balance at this rate. Record it in the group's currency instead.",
    })
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(currency()).toHaveFocus())
    expect(currency()).toHaveAccessibleDescription(/No payment in EUR fits/)
  })

  it('a balance past one payment’s limit promises no exact settlement', async () => {
    const user = userEvent.setup()
    const huge = 10n ** 15n // one more than one payment's max
    render(
      <SettlePage
        ctx={{
          ...settleCtx,
          members: [
            { ...settleCtx.members[0]!, net: huge },
            { ...settleCtx.members[1]!, net: -huge },
          ],
        }}
      />,
    )
    await user.selectOptions(currency(), 'EUR')
    expect(
      screen.getByText(
        'Up to $9,999,999,999,999.99 in USD in one payment, once converted: this balance is larger, so it takes several.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/can settle it exactly/)).toBeNull()
  })

  it('no payment in the currency fits: the form says so on the currency', async () => {
    // A $0.01 balance at a manual 2 USD/EUR: even €0.01 is $0.02.
    const user = userEvent.setup()
    render(
      <SettlePage
        ctx={{
          ...settleCtx,
          members: [
            { ...settleCtx.members[0]!, net: 1n },
            { ...settleCtx.members[1]!, net: -1n },
          ],
        }}
      />,
    )
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '0.01')
    await user.click(await screen.findByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '2')
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(settle).not.toHaveBeenCalled()
    expect(currency()).toHaveFocus()
    expect(currency()).toHaveAccessibleDescription(/No payment in EUR fits/)
    expect(screen.getByLabelText('Amount')).not.toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })

  it('"no payment fits" clears once its rate or pair changes', async () => {
    // A $0.01 balance: €0.01 at a manual 2 is $0.02 (none fits); at 1 it fits.
    const user = userEvent.setup()
    render(
      <SettlePage
        ctx={{
          ...settleCtx,
          members: [
            { ...settleCtx.members[0]!, net: 1n },
            { ...settleCtx.members[1]!, net: -1n },
            { id: id(3), name: 'Cara', order: 2, removed: false, net: 0n },
          ],
        }}
      />,
    )
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '0.01')
    await user.click(await screen.findByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '2')
    const record = () =>
      user.click(screen.getByRole('button', { name: 'Record payment' }))
    await record()
    expect(currency()).toHaveAccessibleDescription(/No payment in EUR fits/)
    await user.clear(rateInput())
    await user.type(rateInput(), '1')
    expect(screen.queryByText(/No payment in EUR fits/)).toBeNull()
    expect(currency()).not.toHaveAttribute('aria-invalid', 'true')

    // Back to 2, refused again; then another payer clears it too.
    await user.clear(rateInput())
    await user.type(rateInput(), '2')
    await record()
    expect(screen.getByText(/No payment in EUR fits/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText(/^From/), id(3))
    expect(screen.queryByText(/No payment in EUR fits/)).toBeNull()
  })

  it('an RPC "no payment fits" fixed by a new rate leaves no stale notice after closing', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<SettlePage />)
    await user.selectOptions(currency(), 'EUR')
    await user.type(screen.getByLabelText('Amount'), '1')
    await screen.findByText('≈ $1.10')
    settle.mockResolvedValue({
      status: 'rejected',
      code: 'NO_PAYMENT_FITS',
      field: 'currency',
      message:
        "No payment in EUR fits this balance at this rate. Record it in the group's currency instead.",
    })
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(currency()).toHaveFocus())
    // The fix: another rate. The refusal is obsolete with its error.
    await user.click(screen.getByRole('button', { name: 'Edit rate' }))
    await user.type(rateInput(), '1.2')
    expect(currency()).not.toHaveAccessibleDescription(/No payment/)
    await user.keyboard('{Escape}')
    nav.search = ''
    rerender(<SettlePage />)
    expect(screen.queryByLabelText('Amount')).toBeNull()
    expect(
      screen.queryByText(/Not recorded:/, { selector: 'p:not([aria-live])' }),
    ).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fix it' })).toBeNull()
  })

  it('back to the group currency prefills the cap again', async () => {
    const user = userEvent.setup()
    render(<SettlePage />)
    await user.selectOptions(currency(), 'EUR')
    await user.selectOptions(currency(), 'USD')
    expect(screen.getByLabelText('Amount')).toHaveValue('30.00')
  })
})
