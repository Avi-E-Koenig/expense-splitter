export {}

const store = new Map<string, string>()
const maybeSingle = vi.fn()
const eq = vi.fn(() => ({ maybeSingle }))
const from = vi.fn(() => ({ select: () => ({ eq }) }))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      store.has(name) ? { name, value: store.get(name) } : undefined,
  }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createReadOnlyClient: async () => ({ from }),
}))

const { LAST_GROUP_COOKIE, isRememberedGroup, lastGroupPath } =
  await import('./last-group')

const GROUP = '00000000-0000-4000-8000-000000000800'

beforeEach(() => {
  store.clear()
  maybeSingle.mockReset()
  eq.mockClear()
  from.mockClear()
})

describe('lastGroupPath (#51)', () => {
  it('is "/" without the cookie, and asks nothing', async () => {
    expect(await lastGroupPath()).toBe('/')
    expect(from).not.toHaveBeenCalled()
  })

  it('is "/" for a cookie that is not a UUID, and asks nothing', async () => {
    for (const value of [
      '',
      'abc',
      `${GROUP}/../x`,
      'ABCDEF00-0000-4000-8000-000000000800',
    ]) {
      store.set(LAST_GROUP_COOKIE, value)
      expect(await lastGroupPath()).toBe('/')
    }
    expect(from).not.toHaveBeenCalled()
  })

  it('is the group when RLS still shows it to this user', async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: { id: GROUP }, error: null })
    expect(await lastGroupPath()).toBe(`/groups/${GROUP}`)
    expect(from).toHaveBeenCalledWith('groups')
    expect(eq).toHaveBeenCalledWith('id', GROUP)
  })

  it('is "/" for a deleted group or a membership that ended (no row)', async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: null, error: null })
    expect(await lastGroupPath()).toBe('/')
  })

  it('is "/" when the lookup fails', async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect(await lastGroupPath()).toBe('/')
    maybeSingle.mockRejectedValue(new Error('network'))
    expect(await lastGroupPath()).toBe('/')
  })
})

describe('isRememberedGroup', () => {
  it('is true only for the group the cookie names', async () => {
    expect(await isRememberedGroup(GROUP)).toBe(false)
    store.set(LAST_GROUP_COOKIE, GROUP)
    expect(await isRememberedGroup(GROUP)).toBe(true)
    expect(
      await isRememberedGroup('00000000-0000-4000-8000-000000000801'),
    ).toBe(false)
  })
})
