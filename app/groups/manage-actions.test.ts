export {}

const rpc = vi.fn()
const getClaims = vi.fn()
const revalidatePath = vi.fn()

vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ rpc, auth: { getClaims } }),
}))
vi.mock('next/cache', () => ({
  revalidatePath: (...a: unknown[]) => revalidatePath(...a),
}))

const actions = await import('./manage-actions')

const USER = '00000000-0000-4000-8000-000000000900'
const GROUP = '00000000-0000-4000-8000-000000000800'
const MEMBER = '00000000-0000-4000-8000-000000000001'
const REQ = '00000000-0000-4000-8000-000000000005'

const groupResult = { group_id: GROUP, replayed: false, ledger_revision: '3' }
const memberResult = { ...groupResult, member_id: MEMBER }

beforeEach(() => {
  rpc.mockReset()
  revalidatePath.mockReset()
  getClaims.mockResolvedValue({ data: { claims: { sub: USER } } })
})

const cases = [
  [
    'createGroupAction',
    'create_group',
    {
      p_request_id: REQ,
      p_name: 'Ski trip',
      p_description: null,
      p_currency: 'EUR',
      p_owner_name: 'Sam',
      p_avatar_color: '#6366F1',
    },
    { ...memberResult, ledger_revision: '0' },
  ],
  [
    'updateGroupAction',
    'update_group',
    {
      p_group_id: GROUP,
      p_request_id: REQ,
      p_name: 'Ski trip',
      p_description: 'Feb',
      p_currency: 'EUR',
    },
    groupResult,
  ],
  [
    'deleteGroupAction',
    'delete_group',
    { p_group_id: GROUP, p_request_id: REQ, p_expected_revision: '3' },
    { ...groupResult, deleted: true },
  ],
  [
    'addMemberAction',
    'add_member',
    {
      p_group_id: GROUP,
      p_request_id: REQ,
      p_name: 'Kai',
      p_avatar_color: '#14B8A6',
    },
    { ...memberResult, restored: false },
  ],
  [
    'restoreMemberAction',
    'restore_member',
    { p_group_id: GROUP, p_request_id: REQ, p_member_id: MEMBER },
    { ...memberResult, restored: true },
  ],
  [
    'renameMemberAction',
    'rename_member',
    { p_group_id: GROUP, p_request_id: REQ, p_member_id: MEMBER, p_name: 'K' },
    memberResult,
  ],
  [
    'removeMemberAction',
    'remove_member',
    { p_group_id: GROUP, p_request_id: REQ, p_member_id: MEMBER },
    memberResult,
  ],
] as const

type Action = (u: string, a: unknown) => Promise<unknown>
const call = (name: string) =>
  (actions as unknown as Record<string, Action>)[name]

describe.each(cases)('%s', (name, rpcName, args, result) => {
  it(`calls ${rpcName} as the session user and refreshes`, async () => {
    rpc.mockResolvedValue({ data: result, error: null, status: 200 })
    expect(await call(name)(USER, args)).toEqual({ status: 'saved', result })
    expect(rpc).toHaveBeenCalledWith(rpcName, args)
    expect(revalidatePath).toHaveBeenCalledWith('/groups', 'layout')
  })

  it('refuses an extra or a missing key without calling', async () => {
    const extra = await call(name)(USER, { ...args, p_extra: 'x' })
    expect(extra).toMatchObject({ status: 'rejected', code: 'BAD_REQUEST' })
    const { p_request_id: _, ...missing } = args
    void _
    expect(await call(name)(USER, missing)).toMatchObject({
      code: 'BAD_REQUEST',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('is unknown when the result is malformed or the call throws', async () => {
    rpc.mockResolvedValue({
      data: { replayed: false },
      error: null,
      status: 200,
    })
    expect(await call(name)(USER, args)).toEqual({ status: 'unknown' })
    rpc.mockRejectedValue(new Error('network'))
    expect(await call(name)(USER, args)).toEqual({ status: 'unknown' })
  })
})

describe('session checks', () => {
  const args = cases[6][2]

  it('refuses without a session or as someone else, without calling', async () => {
    getClaims.mockResolvedValue({ data: null })
    expect(await actions.removeMemberAction(USER, args)).toMatchObject({
      code: 'NOT_AUTHENTICATED',
    })
    getClaims.mockResolvedValue({ data: { claims: { sub: GROUP } } })
    expect(await actions.removeMemberAction(USER, args)).toMatchObject({
      code: 'SESSION_CHANGED',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('is unknown when Auth can’t answer, not a lost session', async () => {
    for (const error of [
      { name: 'AuthRetryableFetchError', status: 0 },
      { name: 'AuthApiError', status: 429 },
      { name: 'AuthApiError', status: 503 },
    ]) {
      getClaims.mockResolvedValue({ data: null, error })
      expect(await actions.removeMemberAction(USER, args)).toEqual({
        status: 'unknown',
      })
    }
    // A session that is really gone still says so.
    getClaims.mockResolvedValue({
      data: null,
      error: { name: 'AuthSessionMissingError', status: 400 },
    })
    expect(await actions.removeMemberAction(USER, args)).toMatchObject({
      code: 'NOT_AUTHENTICATED',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('maps a refusal and refreshes nothing', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'BALANCE_NOT_ZERO', details: '-1200' },
      status: 400,
    })
    expect(await actions.removeMemberAction(USER, args)).toMatchObject({
      status: 'rejected',
      code: 'BALANCE_NOT_ZERO',
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('refuses a malformed id or revision', async () => {
    expect(
      await actions.deleteGroupAction(USER, {
        p_group_id: GROUP,
        p_request_id: REQ,
        p_expected_revision: '3.5',
      }),
    ).toMatchObject({ code: 'BAD_REQUEST' })
    expect(
      await actions.removeMemberAction(USER, { ...args, p_member_id: 'x' }),
    ).toMatchObject({ code: 'BAD_REQUEST' })
  })
})
