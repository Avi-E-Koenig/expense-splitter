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
const loadGroupList = vi.fn()
vi.mock('@/lib/dashboard/loaders', () => ({
  loadGroupList: () => loadGroupList(),
}))

const { LAST_GROUP_COOKIE, groupsHome, lastGroupPath } =
  await import('./last-group')

const GROUP = '00000000-0000-4000-8000-000000000800'

beforeEach(() => {
  store.clear()
  loadGroupList.mockReset()
  maybeSingle.mockReset()
  eq.mockClear()
  from.mockClear()
})

describe('lastGroupPath (#51)', () => {
  it('is null without the cookie, and asks nothing', async () => {
    expect(await lastGroupPath()).toBeNull()
    expect(from).not.toHaveBeenCalled()
  })

  it('is null for a cookie that is not a UUID, and asks nothing', async () => {
    for (const value of [
      '',
      'abc',
      `${GROUP}/../x`,
      'ABCDEF00-0000-4000-8000-000000000800',
    ]) {
      store.set(LAST_GROUP_COOKIE, value)
      expect(await lastGroupPath()).toBeNull()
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

  it('is null for a deleted group or a membership that ended (no row)', async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: null, error: null })
    expect(await lastGroupPath()).toBeNull()
  })

  it('is null when the lookup fails', async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect(await lastGroupPath()).toBeNull()
    maybeSingle.mockRejectedValue(new Error('network'))
    expect(await lastGroupPath()).toBeNull()
  })
})

describe('groupsHome (#130)', () => {
  const OTHER = '00000000-0000-4000-8000-000000000801'

  it('is the last-visited group while it is still visible', async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: { id: GROUP }, error: null })
    expect(await groupsHome()).toBe(`/groups/${GROUP}`)
    expect(loadGroupList).not.toHaveBeenCalled()
  })

  it("else the sidebar's first group", async () => {
    store.set(LAST_GROUP_COOKIE, GROUP)
    maybeSingle.mockResolvedValue({ data: null, error: null })
    loadGroupList.mockResolvedValue([{ id: OTHER }, { id: GROUP }])
    expect(await groupsHome()).toBe(`/groups/${OTHER}`)
  })

  it('else the new-group form, also when the list fails', async () => {
    loadGroupList.mockResolvedValue([])
    expect(await groupsHome()).toBe('/groups/new')
    loadGroupList.mockRejectedValue(new Error('get_group_list failed'))
    expect(await groupsHome()).toBe('/groups/new')
  })
})
