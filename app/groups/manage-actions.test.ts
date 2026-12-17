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
    'leaveGroupAction',
    'leave_group',
    { p_group_id: GROUP, p_request_id: REQ, p_expected_revision: '3' },
    memberResult,
  ],
  [
    'addMemberAction',
    'add_member',
    {
      p_group_id: GROUP,
      p_request_id: REQ,
      p_name: 'Kai',
      p_avatar_color: '#14B8A6',
      p_email: null,
    },
    { ...memberResult, restored: false },
  ],
  [
    'addMemberAction',
    'add_member',
    {
      p_group_id: GROUP,
      p_request_id: REQ,
      p_name: 'Kai',
      p_avatar_color: '#14B8A6',
      p_email: 'kai@example.com',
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
  [
    'setMemberEmailAction',
    'set_member_email',
    {
      p_group_id: GROUP,
      p_request_id: REQ,
      p_member_id: MEMBER,
      p_email: 'kai@example.com',
    },
    { ...memberResult, invite_pending: true },
  ],
  [
    'setMemberEmailAction',
    'set_member_email',
    {
      p_group_id: GROUP,
      p_request_id: REQ,
      p_member_id: MEMBER,
      p_email: null,
    },
    { ...memberResult, invite_pending: false },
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
  const args = cases.find((c) => c[1] === 'remove_member')![2]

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

describe('setMemberEmailAction (#19)', () => {
  const args = {
    p_group_id: GROUP,
    p_request_id: REQ,
    p_member_id: MEMBER,
    p_email: 'kai@example.com',
  }

  it('is unknown when the result lacks invite_pending', async () => {
    rpc.mockResolvedValue({ data: memberResult, error: null, status: 200 })
    expect(await actions.setMemberEmailAction(USER, args)).toEqual({
      status: 'unknown',
    })
  })

  it('maps the email refusals to the email field, the rest to the form', async () => {
    for (const [code, field] of [
      ['EMAIL_INVALID', 'email'],
      ['DUPLICATE_EMAIL', 'email'],
      ['MEMBER_LINKED', undefined],
      ['MEMBER_ACCOUNT_DELETED', undefined],
      ['MEMBER_REMOVED', undefined],
    ] as const) {
      rpc.mockResolvedValue({
        data: null,
        error: { message: code },
        status: 400,
      })
      const outcome = await actions.setMemberEmailAction(USER, args)
      expect(outcome).toMatchObject({ status: 'rejected', code })
      expect((outcome as { field?: string }).field).toBe(field)
    }
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'ANONYMOUS_USER' },
      status: 403,
    })
    expect(await actions.setMemberEmailAction(USER, args)).toMatchObject({
      status: 'rejected',
      code: 'ANONYMOUS_USER',
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('refuses an email that isn’t text or null', async () => {
    expect(
      await actions.setMemberEmailAction(USER, {
        ...args,
        p_email: 5 as unknown as string,
      }),
    ).toMatchObject({ code: 'BAD_REQUEST' })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('category actions (#14)', () => {
  const CATEGORY = '00000000-0000-4000-8000-000000000077'
  const createArgs = {
    p_group_id: GROUP,
    p_request_id: REQ,
    p_name: 'Taxi',
    p_icon: 'car',
  }
  const deleteArgs = {
    p_group_id: GROUP,
    p_request_id: REQ,
    p_category_id: CATEGORY,
    p_expected_revision: '3',
  }
  const created = {
    category_id: CATEGORY,
    replayed: false,
    ledger_revision: '4',
  }
  const deleted = {
    ...created,
    deleted: true,
    moved_count: '2',
  }

  it('creates as the session user; the result names its group; refreshes it', async () => {
    rpc.mockResolvedValue({ data: created, error: null, status: 200 })
    expect(await actions.createCategoryAction(USER, createArgs)).toEqual({
      status: 'saved',
      result: { ...created, group_id: GROUP },
    })
    expect(rpc).toHaveBeenCalledWith('create_category', createArgs)
    expect(revalidatePath).toHaveBeenCalledWith(`/groups/${GROUP}`, 'layout')
  })

  it('deletes at the revision shown and reports how many moved', async () => {
    rpc.mockResolvedValue({ data: deleted, error: null, status: 200 })
    expect(await actions.deleteCategoryAction(USER, deleteArgs)).toEqual({
      status: 'saved',
      result: { ...deleted, group_id: GROUP },
    })
    expect(rpc).toHaveBeenCalledWith('delete_category', deleteArgs)
  })

  it('a delete result without a moved count is unknown', async () => {
    rpc.mockResolvedValue({ data: created, error: null, status: 200 })
    expect(await actions.deleteCategoryAction(USER, deleteArgs)).toEqual({
      status: 'unknown',
    })
  })

  it('refuses the wrong shape without calling', async () => {
    expect(
      await actions.createCategoryAction(USER, {
        ...createArgs,
        p_icon: 1,
      } as never),
    ).toMatchObject({ code: 'BAD_REQUEST' })
    expect(
      await actions.deleteCategoryAction(USER, {
        ...deleteArgs,
        p_expected_revision: 'x',
      }),
    ).toMatchObject({ code: 'BAD_REQUEST' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('maps refusals in category words, the limit included', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'DUPLICATE_NAME', code: '22023' },
      status: 400,
    })
    expect(await actions.createCategoryAction(USER, createArgs)).toMatchObject({
      status: 'rejected',
      field: 'name',
      message: 'This group already has a category with that name.',
    })
    rpc.mockResolvedValue({
      data: null,
      error: { message: 'CATEGORY_LIMIT', code: 'P0001' },
      status: 400,
    })
    expect(await actions.createCategoryAction(USER, createArgs)).toMatchObject({
      status: 'rejected',
      code: 'CATEGORY_LIMIT',
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})
