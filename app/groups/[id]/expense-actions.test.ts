import type { SaveExpenseArgs } from '@/lib/expenses/types'

const rpc = vi.fn()
const getClaims = vi.fn()
const revalidatePath = vi.fn()

vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ rpc, auth: { getClaims } }),
}))
vi.mock('next/cache', () => ({
  revalidatePath: (...a: unknown[]) => revalidatePath(...a),
}))

const { saveExpenseAction } = await import('./expense-actions')

const USER = '00000000-0000-4000-8000-000000000900'
const GROUP = '00000000-0000-4000-8000-000000000800'
const args: SaveExpenseArgs = {
  p_group_id: GROUP,
  p_request_id: '00000000-0000-4000-8000-000000000005',
  p_amount_minor: '10000',
  p_currency: 'USD',
  p_payer_member_id: '00000000-0000-4000-8000-000000000001',
  p_participant_ids: ['00000000-0000-4000-8000-000000000001'],
  p_occurred_on: '2026-12-15',
  p_category_id: '00000000-0000-4000-8000-000000000100',
  p_description: 'Dinner',
  p_notes: null,
}
const saved = {
  expense_id: '00000000-0000-4000-8000-000000000050',
  replayed: false,
  ledger_revision: '1',
  currency: 'USD',
  amount_minor: '10000',
  group_amount_minor: '10000',
  shares: [
    {
      member_id: '00000000-0000-4000-8000-000000000001',
      share_minor: '10000',
      owed_minor: '0',
    },
  ],
}

beforeEach(() => {
  rpc.mockReset()
  revalidatePath.mockReset()
  getClaims.mockResolvedValue({ data: { claims: { sub: USER } } })
})

const ok = (patch: Record<string, unknown>) =>
  rpc.mockResolvedValue({
    data: { ...saved, ...patch },
    error: null,
    status: 200,
  })

describe('saveExpenseAction', () => {
  it('saves as the session user and refreshes the page and the sidebar', async () => {
    rpc.mockResolvedValue({ data: saved, error: null, status: 200 })
    expect(await saveExpenseAction(USER, args)).toEqual({
      status: 'saved',
      result: saved,
    })
    expect(rpc).toHaveBeenCalledWith('save_expense', args)
    expect(revalidatePath).toHaveBeenCalledWith(`/groups/${GROUP}`)
    expect(revalidatePath).toHaveBeenCalledWith('/groups', 'layout')
  })

  it('passes a non-equal split through; refuses a malformed one (#10)', async () => {
    rpc.mockResolvedValue({ data: saved, error: null, status: 200 })
    const split = {
      ...args,
      p_split_type: 'shares' as const,
      p_split_values: args.p_participant_ids.map(() => '1'),
    }
    await saveExpenseAction(USER, split)
    expect(rpc).toHaveBeenCalledWith('save_expense', split)
    rpc.mockClear()
    for (const bad of [
      { ...args, p_split_type: 'shares' },
      { ...split, p_split_values: [...split.p_split_values, '1'] },
      { ...split, p_split_type: 'equal' },
      { ...split, extra: 1 },
    ]) {
      expect(
        await saveExpenseAction(USER, bad as unknown as SaveExpenseArgs),
      ).toMatchObject({ status: 'rejected' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('passes a manual rate through; refuses a non-string one (#12)', async () => {
    rpc.mockResolvedValue({ data: saved, error: null, status: 200 })
    const manual = { ...args, p_currency: 'EUR', p_manual_rate: '1.1' }
    await saveExpenseAction(USER, manual)
    expect(rpc).toHaveBeenCalledWith('save_expense', manual)
    rpc.mockClear()
    for (const bad of [
      { ...args, p_manual_rate: 1.1 },
      { ...args, p_manual_rate: null },
      { ...manual, extra: 1 },
    ]) {
      expect(
        await saveExpenseAction(USER, bad as unknown as SaveExpenseArgs),
      ).toMatchObject({ status: 'rejected', code: 'BAD_REQUEST' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it("accepts the answer's FX fields, all or none; partial or malformed is unknown", async () => {
    const fx = {
      fx_rate: '1.1',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
    }
    ok(fx)
    expect(await saveExpenseAction(USER, args)).toMatchObject({
      status: 'saved',
      result: fx,
    })
    for (const patch of [
      { ...fx, fx_rate: 1.1 },
      { ...fx, fx_source: 'client' },
      { fx_rate: '1.1' },
    ]) {
      ok(patch)
      expect(await saveExpenseAction(USER, args)).toEqual({ status: 'unknown' })
    }
  })

  it('refuses when the session belongs to someone else now', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'someone-else' } } })
    expect(await saveExpenseAction(USER, args)).toMatchObject({
      status: 'rejected',
      code: 'SESSION_CHANGED',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses without a session', async () => {
    getClaims.mockResolvedValue({ data: null })
    expect(await saveExpenseAction(USER, args)).toMatchObject({
      code: 'NOT_AUTHENTICATED',
    })
  })

  it('maps a refusal and does not revalidate', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'EXPENSE_LIMIT', code: 'P0001' },
      status: 400,
    })
    expect(await saveExpenseAction(USER, args)).toMatchObject({
      status: 'rejected',
      code: 'EXPENSE_LIMIT',
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a thrown error',
      () => rpc.mockRejectedValue(new Error('socket hang up')),
    ],
    [
      'a 503',
      () =>
        rpc.mockResolvedValue({
          data: null,
          error: { message: 'x' },
          status: 503,
        }),
    ],
    [
      'an odd success body',
      () => rpc.mockResolvedValue({ data: 42, error: null, status: 200 }),
    ],
    ['a numeric amount in the result', () => ok({ amount_minor: 10000 })],
    ['a non-decimal amount', () => ok({ amount_minor: '1e5' })],
    ['a missing revision', () => ok({ ledger_revision: undefined })],
    ['no shares', () => ok({ shares: [] })],
    ['a share that is not an object', () => ok({ shares: [null] })],
    [
      'a share with a bad amount',
      () => ok({ shares: [{ ...saved.shares[0], share_minor: '12.5' }] }),
    ],
  ])('%s is unknown, never a throw', async (_label, arrange) => {
    arrange()
    expect(await saveExpenseAction(USER, args)).toEqual({ status: 'unknown' })
  })

  it.each([
    ['an extra field', { ...args, p_shares: [] }],
    ['a numeric amount', { ...args, p_amount_minor: 10000 }],
    ['a bad group id', { ...args, p_group_id: 'x' }],
    ['21 participants', { ...args, p_participant_ids: Array(21).fill('a') }],
  ])('rejects %s before calling the database', async (_label, bad) => {
    expect(
      await saveExpenseAction(USER, bad as unknown as SaveExpenseArgs),
    ).toMatchObject({ status: 'rejected', code: 'BAD_REQUEST' })
    expect(rpc).not.toHaveBeenCalled()
  })
})
