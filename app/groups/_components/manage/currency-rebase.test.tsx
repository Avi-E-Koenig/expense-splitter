import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RebasePlan } from '@/lib/groups/rebase'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}))
const action = {
  previewRebaseAction: vi.fn(),
  confirmRebaseAction: vi.fn(),
}
vi.mock('../../rebase-actions', () => action)

const { CurrencyRebase } = await import('./currency-rebase')

const USER = 'u1'
const GROUP = '00000000-0000-4000-8000-000000000900'
const members = [
  { id: 'm1', name: 'Alex' },
  { id: 'm2', name: 'Kai' },
]

function plan(over: Partial<RebasePlan> = {}): RebasePlan {
  return {
    ledgerRevision: '5',
    epoch: 1,
    rebasesLeft: 9,
    from: 'USD',
    to: 'EUR',
    rate: '0.8',
    source: 'market',
    snapshotId: '7',
    providerUpdatedAt: new Date().toISOString(),
    stale: false,
    balances: [
      { memberId: 'm1', oldNet: 500n, newNet: 400n, reopened: false },
      { memberId: 'm2', oldNet: -500n, newNet: -400n, reopened: false },
    ],
    ...over,
  }
}
const ok = (p: RebasePlan) => ({ status: 'ok', plan: p })
const refused = (code: string, message: string, extra = {}) => ({
  status: 'rejected',
  code,
  message,
  ...extra,
})

function renderIt(currency = 'USD') {
  return render(
    <CurrencyRebase
      userId={USER}
      groupId={GROUP}
      currency={currency as 'USD'}
      members={members}
      rebasesUsed={0}
      locale="en-US"
    />,
  )
}
const select = () => screen.getByLabelText('New currency')
const previewButton = () => screen.getByRole('button', { name: 'Preview' })
const rateBox = () => screen.getByRole('textbox', { name: /^Rate:/ })
const findRate = () => screen.findByRole('textbox', { name: /^Rate:/ })
const lastPreview = () => action.previewRebaseAction.mock.calls.at(-1)![1]
const confirmCall = (i: number) => action.confirmRebaseAction.mock.calls[i]![1]

beforeEach(() => {
  vi.resetAllMocks()
})

describe('a manual rate is bound to its pair (GPT #150 item 1)', () => {
  it('a stale manual preview is not resent for another source currency', async () => {
    const user = userEvent.setup()
    renderIt()
    await user.selectOptions(select(), 'CHF')
    action.previewRebaseAction.mockResolvedValueOnce(
      refused('FX_RATE_REQUIRED', 'Enter a rate.', {
        rateField: true,
        from: 'USD',
      }),
    )
    await user.click(previewButton())
    await user.type(await findRate(), '0.9')
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ to: 'CHF', rate: '0.9', source: 'manual', snapshotId: null })),
    )
    await user.click(previewButton())
    // Another tab moved the group to EUR meanwhile.
    action.confirmRebaseAction.mockResolvedValueOnce(
      refused('REBASE_PREVIEW_STALE', 'The group changed since this preview.', {
        stale: 'revision',
      }),
    )
    action.previewRebaseAction.mockResolvedValueOnce(
      refused('FX_RATE_REQUIRED', 'Enter a rate.', {
        rateField: true,
        from: 'EUR',
      }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Change to CHF' }),
    )
    await waitFor(() =>
      expect(action.previewRebaseAction).toHaveBeenCalledTimes(3),
    )
    expect(lastPreview().p_manual_rate).toBeNull()
    expect(refresh).toHaveBeenCalled()
    // The new rate is asked for the group's current currency, afresh.
    expect(rateBox()).toHaveAccessibleName(/^Rate: 1 Euro equals how many/)
    expect(rateBox()).toHaveValue('')
  })

  it('a manual plan for another source currency is discarded', async () => {
    const user = userEvent.setup()
    renderIt()
    await user.selectOptions(select(), 'CHF')
    action.previewRebaseAction.mockResolvedValueOnce(
      refused('FX_RATE_REQUIRED', 'Enter a rate.', {
        rateField: true,
        from: 'USD',
      }),
    )
    await user.click(previewButton())
    await user.type(await findRate(), '0.9')
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(
        plan({
          from: 'EUR',
          to: 'CHF',
          rate: '0.9',
          source: 'manual',
          snapshotId: null,
        }),
      ),
    )
    await user.click(previewButton())
    expect(screen.queryByRole('button', { name: /^Change to/ })).toBeNull()
    expect(rateBox()).toHaveValue('')
    expect(rateBox()).toHaveAccessibleName(/^Rate: 1 Euro equals how many/)
  })
})

describe('MANUAL_RATE_NOT_ALLOWED on preview (item 2)', () => {
  it('drops the typed rate and previews the market rate', async () => {
    const user = userEvent.setup()
    renderIt()
    await user.selectOptions(select(), 'GBP')
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ to: 'GBP', rate: '0.5', stale: true })),
    )
    await user.click(previewButton())
    await user.click(screen.getByRole('button', { name: 'Enter a rate' }))
    await user.type(await findRate(), '0.6')
    action.previewRebaseAction.mockResolvedValueOnce(
      refused('MANUAL_RATE_NOT_ALLOWED', 'A current market rate is available.'),
    )
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ to: 'GBP', rate: '0.51', snapshotId: '8' })),
    )
    await user.click(previewButton())
    await waitFor(() =>
      expect(action.previewRebaseAction).toHaveBeenCalledTimes(3),
    )
    expect(lastPreview().p_manual_rate).toBeNull()
    expect(screen.queryByRole('textbox', { name: /^Rate:/ })).toBeNull()
    expect(
      await screen.findByRole('button', { name: 'Change to GBP' }),
    ).toBeVisible()
  })
})

describe('an unconfirmed request id (item 3)', () => {
  it('is reused only for the identical confirm', async () => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValue({ status: 'unknown' })
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    expect(confirmCall(1).p_request_id).toBe(confirmCall(0).p_request_id)

    // Another target: a new preview (the earlier write did not land: same
    // epoch and revision), then a new id.
    await user.selectOptions(select(), 'GBP')
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ to: 'GBP', rate: '0.5', snapshotId: '7' })),
    )
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(
      ok(plan({ to: 'GBP', rate: '0.5' })),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Change to GBP' }),
    )
    expect(confirmCall(2).p_request_id).not.toBe(confirmCall(0).p_request_id)
  })

  it('a later epoch: neutral wording, the group refreshed (round 2, item 1)', async () => {
    // The lost USD→EUR request may never have reached the server; another
    // tab's USD→GBP is just as likely. The form does not claim it landed.
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce({ status: 'unknown' })
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    await user.selectOptions(select(), 'JPY')
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ from: 'GBP', to: 'JPY', epoch: 2, ledgerRevision: '6' })),
    )
    await user.click(previewButton())
    await screen.findByRole('button', { name: 'Change to JPY' })
    expect(refresh).toHaveBeenCalled()
    expect(screen.getByText('The group’s currency is now GBP.')).toBeVisible()
    expect(screen.queryByText(/went through/)).toBeNull()
  })

  it('a Preview between two attempts keeps the pending id for the same confirm (round 2, item 2)', async () => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValue(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce({ status: 'unknown' })
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    expect(action.confirmRebaseAction).toHaveBeenCalledTimes(2)
    expect(confirmCall(1).p_request_id).toBe(confirmCall(0).p_request_id)
  })

  it('after a Preview at the same epoch, a different confirm gets a new id', async () => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce({ status: 'unknown' })
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ snapshotId: '8', rate: '0.81' })),
    )
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    expect(action.confirmRebaseAction).toHaveBeenCalledTimes(2)
    expect(confirmCall(1).p_request_id).not.toBe(confirmCall(0).p_request_id)
  })
})

describe('focus and announcements (item 4)', () => {
  it('a refused typed rate: focus on the input, announced in a mounted alert', async () => {
    const user = userEvent.setup()
    renderIt()
    const alerts = screen.getAllByRole('alert')
    await user.selectOptions(select(), 'CHF')
    action.previewRebaseAction.mockResolvedValueOnce(
      refused('FX_RATE_REQUIRED', 'Enter a rate.', {
        rateField: true,
        from: 'USD',
      }),
    )
    await user.click(previewButton())
    await user.type(await findRate(), '-1')
    action.previewRebaseAction.mockResolvedValueOnce(
      refused('MANUAL_RATE_INVALID', 'Enter the rate as a positive number.', {
        rateField: true,
      }),
    )
    await user.click(previewButton())
    expect(rateBox()).toHaveFocus()
    expect(
      alerts.some(
        (a) => a.textContent === 'Enter the rate as a positive number.',
      ),
    ).toBe(true)
  })

  it('after a confirm, focus lands on the result', async () => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    expect(screen.getByText('The group’s currency is now EUR.')).toHaveFocus()
  })

  it('after a stale confirm, focus lands on the new preview', async () => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(
      refused('REBASE_PREVIEW_STALE', 'The group changed since this preview.', {
        stale: 'revision',
      }),
    )
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(plan({ ledgerRevision: '6' })),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Preview: USD to EUR' }),
      ).toHaveFocus(),
    )
  })

  it('another refusal: focus on its message', async () => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(
      refused('NOT_OWNER', 'Only the group’s owner can change the currency.'),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    expect(
      screen.getByText('Only the group’s owner can change the currency.'),
    ).toHaveFocus()
  })
})

describe('a stale confirm is announced whatever the re-preview does (round 2, item 3)', () => {
  const STALE =
    'The group changed since this preview. Check the new numbers, then confirm again.'
  it.each([
    [
      'a rate is now needed',
      refused('FX_RATE_REQUIRED', 'Enter a rate.', {
        rateField: true,
        from: 'EUR',
      }),
    ],
    ['the preview fails to load', { status: 'unknown' }],
  ])('%s', async (_, again) => {
    const user = userEvent.setup()
    renderIt()
    action.previewRebaseAction.mockResolvedValueOnce(ok(plan()))
    await user.click(previewButton())
    action.confirmRebaseAction.mockResolvedValueOnce(
      refused('REBASE_PREVIEW_STALE', STALE, { stale: 'revision' }),
    )
    action.previewRebaseAction.mockResolvedValueOnce(again)
    await user.click(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    )
    await waitFor(() =>
      expect(action.previewRebaseAction).toHaveBeenCalledTimes(2),
    )
    await waitFor(() =>
      expect(
        [
          ...screen.getAllByRole('status'),
          ...screen.getAllByRole('alert'),
        ].some((r) => r.textContent?.includes(STALE)),
      ).toBe(true),
    )
  })
})

describe('the reopened-balance warning (item 5)', () => {
  it('fills an alert mounted before the preview, and describes Confirm', async () => {
    const user = userEvent.setup()
    const { container } = renderIt()
    const before = container.querySelectorAll('[role="alert"]').length
    action.previewRebaseAction.mockResolvedValueOnce(
      ok(
        plan({
          balances: [
            { memberId: 'm1', oldNet: 0n, newNet: 1n, reopened: true },
            { memberId: 'm2', oldNet: 0n, newNet: -1n, reopened: true },
          ],
        }),
      ),
    )
    await act(() => user.click(previewButton()))
    const warning = screen
      .getAllByRole('alert')
      .find((a) => a.textContent?.startsWith('Rounding reopens 2'))!
    expect(warning).toBeDefined()
    expect(container.querySelectorAll('[role="alert"]').length).toBe(before)
    expect(
      await screen.findByRole('button', { name: 'Change to EUR' }),
    ).toHaveAccessibleDescription(
      /^Rounding reopens 2 settled balances: Alex, Kai\./,
    )
  })
})
