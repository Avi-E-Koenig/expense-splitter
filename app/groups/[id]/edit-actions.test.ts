import type {
  DeleteExpenseArgs,
  DeleteSettlementArgs,
  UpdateExpenseArgs,
} from '@/lib/ledger/edit-contract'

const rpc = vi.fn()
const getClaims = vi.fn()
const revalidatePath = vi.fn()

vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ rpc, auth: { getClaims } }),
}))
vi.mock('next/cache', () => ({
  revalidatePath: (...a: unknown[]) => revalidatePath(...a),
}))

const { updateExpenseAction, deleteExpenseAction, deleteSettlementAction } =
  await import('./edit-actions')

const USER = '00000000-0000-4000-8000-000000000900'
const GROUP = '00000000-0000-4000-8000-000000000800'
const EXPENSE = '00000000-0000-4000-8000-000000000050'
const SETTLEMENT = '00000000-0000-4000-8000-000000000060'
const MEMBER = '00000000-0000-4000-8000-000000000001'
const REQUEST = '00000000-0000-4000-8000-000000000005'

const update: UpdateExpenseArgs = {
  p_group_id: GROUP,
  p_expense_id: EXPENSE,
  p_expected_version: 2,
  p_request_id: REQUEST,
  p_amount_minor: '10000',
  p_currency: 'USD',
  p_payer_member_id: MEMBER,
  p_participant_ids: [MEMBER],
  p_occurred_on: '2026-12-15',
  p_category_id: '00000000-0000-4000-8000-000000000100',
  p_description: 'Dinner',
  p_notes: null,
  p_split_type: 'equal',
}
const updated = {
  expense_id: EXPENSE,
  replayed: false,
  ledger_revision: '7',
  currency: 'USD',
  amount_minor: '10000',
  group_amount_minor: '10000',
  version: 3,
  shares: [{ member_id: MEMBER, share_minor: '10000', owed_minor: '0' }],
}
const delExpense: DeleteExpenseArgs = {
  p_group_id: GROUP,
  p_expense_id: EXPENSE,
  p_expected_version: 2,
  p_request_id: REQUEST,
}
const delSettlement: DeleteSettlementArgs = {
  p_group_id: GROUP,
  p_settlement_id: SETTLEMENT,
  p_request_id: REQUEST,
}

beforeEach(() => {
  rpc.mockReset()
  revalidatePath.mockReset()
  getClaims.mockResolvedValue({ data: { claims: { sub: USER } } })
})

describe('updateExpenseAction', () => {
  it('calls update_expense as the session user and refreshes the page and sidebar', async () => {
    rpc.mockResolvedValue({ data: updated, error: null, status: 200 })
    expect(await updateExpenseAction(USER, update)).toEqual({
      status: 'saved',
      result: updated,
    })
    expect(rpc).toHaveBeenCalledWith('update_expense', update)
    expect(revalidatePath).toHaveBeenCalledWith(`/groups/${GROUP}`)
    expect(revalidatePath).toHaveBeenCalledWith('/groups', 'layout')
  })

  it('reports a conflict with the current version', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'VERSION_CONFLICT', details: '5' },
      status: 409,
    })
    expect(await updateExpenseAction(USER, update)).toEqual({
      status: 'conflict',
      currentVersion: 5,
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('reports a rebase since the review (#173), with the epoch and currency now', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'GROUP_CURRENCY_CHANGED', details: '1 EUR' },
      status: 409,
    })
    expect(
      await updateExpenseAction(USER, { ...update, p_expected_epoch: 0 }),
    ).toEqual({ status: 'rebased', epoch: 1, currency: 'EUR' })
    expect(rpc).toHaveBeenCalledWith('update_expense', {
      ...update,
      p_expected_epoch: 0,
    })
  })

  it('reports a deleted expense as gone', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'EXPENSE_NOT_FOUND' },
      status: 404,
    })
    expect(await updateExpenseAction(USER, update)).toEqual({ status: 'gone' })
  })

  it('reads SPLIT_TYPE_NOT_EDITABLE as a final refusal', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'SPLIT_TYPE_NOT_EDITABLE', details: 'exact' },
      status: 400,
    })
    expect(await updateExpenseAction(USER, update)).toEqual({
      status: 'rejected',
      code: 'SPLIT_TYPE_NOT_EDITABLE',
      message: "This expense's split can't be edited yet.",
    })
  })

  it('sends a non-equal split as it came', async () => {
    rpc.mockResolvedValue({ data: updated, error: null, status: 200 })
    const exact = {
      ...update,
      p_split_type: 'exact' as const,
      p_split_values: ['10000'],
    }
    expect(await updateExpenseAction(USER, exact)).toMatchObject({
      status: 'saved',
    })
    expect(rpc).toHaveBeenCalledWith('update_expense', exact)
  })

  it('sends a manual rate as it came (#12)', async () => {
    rpc.mockResolvedValue({ data: updated, error: null, status: 200 })
    const manual = { ...update, p_currency: 'EUR', p_manual_rate: '0.9' }
    expect(await updateExpenseAction(USER, manual)).toMatchObject({
      status: 'saved',
    })
    expect(rpc).toHaveBeenCalledWith('update_expense', manual)
  })

  it.each([
    ['a non-string manual rate', { ...update, p_manual_rate: 0.9 }],
    ['an extra key', { ...update, p_extra: 1 }],
    ['no split type', { ...update, p_split_type: undefined }],
    ['split values for equal', { ...update, p_split_values: ['1'] }],
    ['a missing version', { ...update, p_expected_version: undefined }],
    ['a zero version', { ...update, p_expected_version: 0 }],
    ['a bad expense id', { ...update, p_expense_id: 'x' }],
  ])('refuses %s without calling the RPC', async (_, args) => {
    expect(
      await updateExpenseAction(USER, args as unknown as UpdateExpenseArgs),
    ).toMatchObject({ status: 'rejected', code: 'BAD_REQUEST' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a page rendered for another user', async () => {
    expect(
      await updateExpenseAction('00000000-0000-4000-8000-000000000999', update),
    ).toMatchObject({ status: 'rejected', code: 'SESSION_CHANGED' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('is unknown on a throw, a 5xx or a result for another expense', async () => {
    rpc.mockRejectedValueOnce(new Error('offline'))
    expect(await updateExpenseAction(USER, update)).toEqual({
      status: 'unknown',
    })
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'x' },
      status: 503,
    })
    expect(await updateExpenseAction(USER, update)).toEqual({
      status: 'unknown',
    })
    rpc.mockResolvedValueOnce({
      data: { ...updated, expense_id: SETTLEMENT },
      error: null,
      status: 200,
    })
    expect(await updateExpenseAction(USER, update)).toEqual({
      status: 'unknown',
    })
  })
})

describe('deleteExpenseAction', () => {
  it('calls delete_expense and returns the revision', async () => {
    const result = {
      expense_id: EXPENSE,
      replayed: false,
      ledger_revision: '8',
    }
    rpc.mockResolvedValue({ data: result, error: null, status: 200 })
    expect(await deleteExpenseAction(USER, delExpense)).toEqual({
      status: 'deleted',
      result,
    })
    expect(rpc).toHaveBeenCalledWith('delete_expense', delExpense)
    expect(revalidatePath).toHaveBeenCalledWith(`/groups/${GROUP}`)
  })

  it('reports a conflict', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'VERSION_CONFLICT', details: '3' },
      status: 409,
    })
    expect(await deleteExpenseAction(USER, delExpense)).toEqual({
      status: 'conflict',
      currentVersion: 3,
    })
  })

  it('refuses a malformed request', async () => {
    expect(
      await deleteExpenseAction(USER, {
        ...delExpense,
        p_expected_version: 1.5,
      }),
    ).toMatchObject({ code: 'BAD_REQUEST' })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('deleteSettlementAction', () => {
  it('calls delete_settlement', async () => {
    const result = {
      settlement_id: SETTLEMENT,
      replayed: true,
      ledger_revision: '9',
    }
    rpc.mockResolvedValue({ data: result, error: null, status: 200 })
    expect(await deleteSettlementAction(USER, delSettlement)).toEqual({
      status: 'deleted',
      result,
    })
    expect(rpc).toHaveBeenCalledWith('delete_settlement', delSettlement)
  })

  it('reports an already-deleted settlement as gone', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'SETTLEMENT_NOT_FOUND' },
      status: 404,
    })
    expect(await deleteSettlementAction(USER, delSettlement)).toEqual({
      status: 'gone',
    })
  })

  it('refuses a request with an extra key', async () => {
    expect(
      await deleteSettlementAction(USER, {
        ...delSettlement,
        p_expected_version: 1,
      } as DeleteSettlementArgs),
    ).toMatchObject({ code: 'BAD_REQUEST' })
  })
})
