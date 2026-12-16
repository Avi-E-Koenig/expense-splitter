import { beforeEach, describe, expect, it, vi } from 'vitest'

// #19: every /groups loader claims the user's member links before it
// reads, so a direct link to a group they were just added to (or to its
// settings) renders even when the page loads before the sidebar.

const log: string[] = []
let claim: { promise: Promise<void>; release: () => void }
let claimAnswer: { data: unknown; error: { message: string } | null }

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release }
}

const client = {
  auth: {
    getClaims: async () => ({
      data: { claims: { sub: 'u1', is_anonymous: false } },
    }),
  },
  rpc: async (fn: string) => {
    log.push(`rpc:${fn}`)
    await claim.promise
    log.push(`done:${fn}`)
    return claimAnswer
  },
  from: (table: string) => {
    log.push(`read:${table}`)
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: { owner_id: 'u1' }, error: null }),
    }
    return chain
  },
}

vi.mock('@/lib/supabase/server', () => ({
  createReadOnlyClient: async () => client,
}))
vi.mock('./read', () => ({
  readGroupList: async () => {
    log.push('read:group_list')
    return []
  },
  readDashboard: async () => {
    log.push('read:snapshot')
    return null
  },
}))
vi.mock('./categories', () => ({
  readGroupCategories: async () => {
    log.push('read:categories')
    return []
  },
}))

const queries = await import('./loaders')

const GROUP = '00000000-0000-4000-8000-000000000001'

/** Every loader that reads group data, called as a page would. */
const LOADERS: Record<string, () => Promise<unknown>> = {
  loadGroupList: () => queries.loadGroupList(),
  loadDashboard: () => queries.loadDashboard(GROUP),
  loadGroupCategories: () => queries.loadGroupCategories(GROUP),
  isGroupOwner: () => queries.isGroupOwner(GROUP),
}

/** The exports that read no group data. */
const NOT_LOADERS = ['currentUserId', 'isGuest', 'claimMemberLinks']

beforeEach(() => {
  log.length = 0
  claim = deferred()
  claimAnswer = { data: [], error: null }
})

describe('the /groups loaders', () => {
  it('are all covered here: a new one must claim first too', () => {
    const exported = Object.keys(queries).filter(
      (k) => typeof (queries as Record<string, unknown>)[k] === 'function',
    )
    expect(exported.sort()).toEqual(
      [...Object.keys(LOADERS), ...NOT_LOADERS].sort(),
    )
  })

  for (const [name, load] of Object.entries(LOADERS)) {
    it(`${name} reads only once the claim has finished`, async () => {
      const pending = load()
      // Let everything that doesn't wait on the claim run.
      await new Promise((r) => setTimeout(r, 0))
      expect(log).toEqual(['rpc:claim_member_links'])
      claim.release()
      await pending
      expect(log[1]).toBe('done:claim_member_links')
      expect(log.length).toBeGreaterThan(2)
      expect(log.slice(2).every((e) => e.startsWith('read:'))).toBe(true)
    })

    it(`${name} still reads when the claim fails`, async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      claimAnswer = { data: null, error: { message: 'boom' } }
      claim.release()
      await load()
      expect(log.some((e) => e.startsWith('read:'))).toBe(true)
      expect(error).toHaveBeenCalledWith('claim_member_links failed:', 'boom')
    })
  }
})

describe('claimMemberLinks', () => {
  it('returns the groups the user was added to', async () => {
    const link = { group_id: GROUP, group_name: 'Trip', member_id: GROUP }
    claimAnswer = { data: [link], error: null }
    claim.release()
    await expect(queries.claimMemberLinks()).resolves.toEqual([link])
  })

  it('treats a malformed answer as no links, and logs it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    claimAnswer = { data: [{ group_id: 1 }], error: null }
    claim.release()
    await expect(queries.claimMemberLinks()).resolves.toEqual([])
    expect(error).toHaveBeenCalledWith(
      'claim_member_links failed:',
      'unexpected result',
    )
  })
})
