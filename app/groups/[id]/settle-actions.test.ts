import type { RecordSettlementArgs } from '@/lib/settlements/types'

const rpc = vi.fn()
const getClaims = vi.fn()
const revalidatePath = vi.fn()

vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ rpc, auth: { getClaims } }),
}))
vi.mock('next/cache', () => ({
  revalidatePath: (...a: unknown[]) => revalidatePath(...a),
}))

const { recordSettlementAction } = await import('./settle-actions')

const USER = '00000000-0000-4000-8000-000000000900'
const GROUP = '00000000-0000-4000-8000-000000000800'
const FROM = '00000000-0000-4000-8000-000000000001'
const TO = '00000000-0000-4000-8000-000000000002'
const args: RecordSettlementArgs = {
  p_group_id: GROUP,
  p_request_id: '00000000-0000-4000-8000-000000000005',
  p_from_member: FROM,
  p_to_member: TO,
  p_amount_minor: '4500',
  p_currency: 'USD',
  p_occurred_on: '2026-12-15',
  p_note: null,
}
const recorded = {
  settlement_id: '00000000-0000-4000-8000-000000000060',
  replayed: false,
  ledger_revision: '7',
  currency: 'USD',
  amount_minor: '4500',
  group_amount_minor: '4500',
  from_member: FROM,
  to_member: TO,
  from_net_minor: '0',
  to_net_minor: '1200',
  remaining_minor: '0',
}

beforeEach(() => {
  rpc.mockReset()
  revalidatePath.mockReset()
  getClaims.mockResolvedValue({ data: { claims: { sub: USER } } })
})

describe('recordSettlementAction', () => {
  it('records as the session user and refreshes the page and the sidebar', async () => {
    rpc.mockResolvedValue({ data: recorded, error: null, status: 200 })
    expect(await recordSettlementAction(USER, args)).toEqual({
      status: 'saved',
      result: recorded,
    })
    expect(rpc).toHaveBeenCalledWith('record_settlement', args)
    expect(revalidatePath).toHaveBeenCalledWith(`/groups/${GROUP}`)
    expect(revalidatePath).toHaveBeenCalledWith('/groups', 'layout')
  })

  it('refuses malformed arguments without calling the database', async () => {
    for (const bad of [
      { ...args, p_group_id: 'nope' },
      { ...args, p_amount_minor: 4500 },
      { ...args, p_note: 3 },
      { ...args, extra: 1 },
      null,
    ]) {
      expect(
        await recordSettlementAction(USER, bad as RecordSettlementArgs),
      ).toMatchObject({ status: 'rejected', code: 'BAD_REQUEST' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('passes a manual rate through; refuses a non-string one (#12)', async () => {
    const fx = {
      fx_rate: '2',
      fx_source: 'manual',
      fx_provider_ts: null,
      fx_stale_at_save: false,
    }
    rpc.mockResolvedValue({
      data: { ...recorded, ...fx },
      error: null,
      status: 200,
    })
    const manual = { ...args, p_currency: 'EUR', p_manual_rate: '2' }
    expect(await recordSettlementAction(USER, manual)).toMatchObject({
      status: 'saved',
      result: fx,
    })
    expect(rpc).toHaveBeenCalledWith('record_settlement', manual)
    rpc.mockClear()
    for (const bad of [
      { ...args, p_manual_rate: 2 },
      { ...manual, extra: 1 },
    ]) {
      expect(
        await recordSettlementAction(
          USER,
          bad as unknown as RecordSettlementArgs,
        ),
      ).toMatchObject({ status: 'rejected', code: 'BAD_REQUEST' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('is unknown on partial FX fields in the answer', async () => {
    rpc.mockResolvedValue({
      data: { ...recorded, fx_rate: '2' },
      error: null,
      status: 200,
    })
    expect(await recordSettlementAction(USER, args)).toEqual({
      status: 'unknown',
    })
  })

  it('refuses when the session now belongs to someone else', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'someone' } } })
    expect(await recordSettlementAction(USER, args)).toMatchObject({
      status: 'rejected',
      code: 'SESSION_CHANGED',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('maps a refusal, with the new cap as money', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'AMOUNT_EXCEEDS_BALANCE', details: '3000' },
      status: 400,
    })
    expect(await recordSettlementAction(USER, args)).toMatchObject({
      status: 'rejected',
      field: 'amount',
      message: expect.stringContaining('$30.00'),
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('is unknown (retry it unchanged) on a malformed result or a throw', async () => {
    rpc.mockResolvedValue({
      data: { ...recorded, remaining_minor: 12 },
      error: null,
      status: 200,
    })
    expect(await recordSettlementAction(USER, args)).toEqual({
      status: 'unknown',
    })
    rpc.mockRejectedValue(new Error('network'))
    expect(await recordSettlementAction(USER, args)).toEqual({
      status: 'unknown',
    })
  })
})
