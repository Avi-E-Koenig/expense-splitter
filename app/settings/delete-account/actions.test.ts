// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = { signOut: vi.fn(), getClaims: vi.fn(), getUser: vi.fn() }
const rpc = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ auth, rpc }),
}))
const deleteUser = vi.fn()
const createAdminClient = vi.fn(() => ({ auth: { admin: { deleteUser } } }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient }))
const jar = new Map<string, string>()
const deleted: string[] = []
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    delete: (name: string) => deleted.push(name),
  }),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))

const { deleteAccount, signInAgain } = await import('./actions')

const NOW = 1_800_000_000
const PLAN = 'f'.repeat(64)
const recent = { amr: [{ method: 'password', timestamp: NOW - 60 }] }
function form(extra: Record<string, string> = {}) {
  const data = new FormData()
  for (const [k, v] of Object.entries({
    confirm: 'DELETE',
    user: 'user-a',
    plan: PLAN,
    ...extra,
  })) {
    data.set(k, v)
  }
  return data
}
const submit = (extra?: Record<string, string>) =>
  deleteAccount({}, form(extra))

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000)
  for (const fn of [...Object.values(auth), rpc, deleteUser]) fn.mockReset()
  createAdminClient.mockClear()
  jar.clear()
  deleted.length = 0
  auth.getUser.mockResolvedValue({
    data: { user: { id: 'user-a', is_anonymous: false } },
    error: null,
  })
  auth.getClaims.mockResolvedValue({
    data: { claims: { sub: 'user-a', ...recent } },
  })
  auth.signOut.mockResolvedValue({ error: null })
  rpc.mockResolvedValue({ data: [], error: null })
  deleteUser.mockResolvedValue({ data: {}, error: null })
})

describe('deleteAccount', () => {
  it('deletes the data, then the Auth user, then signs out', async () => {
    await expect(submit()).rejects.toThrow('REDIRECT /account-deleted')
    // No target id: only the confirmed plan; the user comes from the JWT.
    expect(rpc).toHaveBeenCalledWith('delete_account_data', { p_plan: PLAN })
    expect(deleteUser).toHaveBeenCalledWith('user-a')
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(
      deleteUser.mock.invocationCallOrder[0],
    )
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('needs the typed word before touching anything', async () => {
    expect(await submit({ confirm: 'delete' })).toEqual({
      field: 'Type DELETE in capitals to confirm.',
    })
    expect(auth.getUser).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses when nobody, a guest or someone else is signed in', async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: {} })
    expect((await submit()).ended).toBe(true)
    auth.getUser.mockResolvedValue({
      data: { user: { id: 'user-a', is_anonymous: true } },
      error: null,
    })
    expect((await submit()).ended).toBe(true)
    auth.getUser.mockResolvedValue({
      data: { user: { id: 'user-b', is_anonymous: false } },
      error: null,
    })
    expect((await submit()).ended).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('asks for a fresh sign-in when the last one is over 10 minutes old', async () => {
    auth.getClaims.mockResolvedValue({
      data: {
        claims: {
          sub: 'user-a',
          amr: [{ method: 'password', timestamp: NOW - 601 }],
        },
      },
    })
    expect(await submit()).toEqual({ stale: true })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('the database’s REAUTH_REQUIRED asks for a fresh sign-in', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'REAUTH_REQUIRED' },
    })
    expect(await submit()).toEqual({ stale: true })
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('PLAN_CHANGED reloads the page to confirm the new plan', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '22023', message: 'PLAN_CHANGED' },
    })
    await expect(submit()).rejects.toThrow(
      'REDIRECT /settings/delete-account?changed=1',
    )
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('a definite refusal: nothing deleted, no Auth delete', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: '' },
    })
    const state = await submit()
    expect(state.message).toMatch(/Nothing was deleted/)
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('a lost answer is not "nothing deleted" (GPT #4)', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '', message: 'TypeError: fetch failed' },
    })
    const state = await submit()
    expect(state.unknown).toBe(true)
    expect(state.message).toMatch(/couldn’t confirm/)
    expect(state.message).not.toMatch(/Nothing was deleted/)
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('after an unknown outcome, a refusal speaks for this attempt only (GPT round 2, #3)', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: '' } })
    const state = await deleteAccount({ unknown: true }, form())
    expect(state.unknown).toBe(true)
    expect(state.message).toMatch(/This attempt didn’t delete anything/)
    expect(state.message).toMatch(/earlier attempt/)
    expect(state.message).not.toMatch(/Nothing was deleted/)
  })

  it('the unresolved state survives a field refusal and a missing admin client', async () => {
    expect(
      await deleteAccount({ unknown: true }, form({ confirm: 'x' })),
    ).toMatchObject({ unknown: true, field: expect.any(String) })
    expect(
      await deleteAccount({ partial: true }, form({ confirm: 'x' })),
    ).toMatchObject({ partial: true })
    createAdminClient.mockImplementationOnce(() => {
      throw new Error('no key')
    })
    const state = await deleteAccount({ unknown: true }, form())
    expect(state.unknown).toBe(true)
    expect(state.message).toMatch(/This attempt didn’t delete anything/)
  })

  it('a refusal on a retry after a partial deletion stays partial', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: '' } })
    const state = await deleteAccount({ partial: true }, form())
    expect(state.partial).toBe(true)
    expect(state.message).not.toMatch(/Nothing was deleted/)
  })

  it('says so when the data is gone but the Auth delete failed', async () => {
    deleteUser.mockResolvedValue({ data: null, error: { status: 500 } })
    const state = await submit()
    expect(state.partial).toBe(true)
    expect(state.message).toMatch(/Try again/)
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it('without an admin client, deletes nothing (GPT #2)', async () => {
    createAdminClient.mockImplementationOnce(() => {
      throw new Error('SUPABASE_SECRET_KEY missing or not a secret key')
    })
    const state = await submit()
    expect(state.message).toMatch(/isn’t available here/)
    expect(state.partial).toBeUndefined()
    expect(rpc).not.toHaveBeenCalled()
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('a retry after a partial failure finishes (the data step is a no-op)', async () => {
    deleteUser.mockResolvedValueOnce({ data: null, error: { status: 500 } })
    expect((await submit()).partial).toBe(true)
    await expect(submit()).rejects.toThrow('REDIRECT /account-deleted')
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(deleteUser).toHaveBeenCalledTimes(2)
  })

  it('counts only Auth’s user_not_found as already deleted (GPT #5)', async () => {
    deleteUser.mockResolvedValue({
      data: null,
      error: { status: 404, code: 'user_not_found' },
    })
    await expect(submit()).rejects.toThrow('REDIRECT /account-deleted')
  })

  it('a bare 404 (a routing failure) is not success', async () => {
    deleteUser.mockResolvedValue({ data: null, error: { status: 404 } })
    expect((await submit()).partial).toBe(true)
    deleteUser.mockResolvedValue({
      data: null,
      error: { status: 404, code: 'not_found' },
    })
    expect((await submit()).partial).toBe(true)
  })

  it('clears the session cookies itself when sign-out fails', async () => {
    jar.set('sb-x-auth-token', 'v')
    jar.set('theme', 'dark')
    auth.signOut.mockResolvedValue({ error: { status: 500 } })
    await expect(submit()).rejects.toThrow('REDIRECT /account-deleted')
    expect(deleted).toEqual(['sb-x-auth-token'])
  })
})

describe('signInAgain', () => {
  it('signs out and returns to this page through sign-in', async () => {
    await expect(signInAgain()).rejects.toThrow(
      'REDIRECT /sign-in?next=%2Fsettings%2Fdelete-account',
    )
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })
})
