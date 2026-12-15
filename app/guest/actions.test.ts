// @vitest-environment node
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The request's own session (createActionClient).
const getClaims = vi.fn()
const getUser = vi.fn()
const signOut = vi.fn()
const currentRpc = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({
    auth: { getClaims, getUser, signOut },
    rpc: currentRpc,
  }),
}))

// The detached client holding the browser's new tokens.
const setSession = vi.fn()
const freshRpc = vi.fn()
const NEW_COOKIE = { name: 'sb-x-auth-token', value: 'new', options: {} }
vi.mock('./handoff', async (original) => ({
  ...(await original<typeof import('./handoff')>()),
  detachedClient: () => ({
    supabase: { auth: { setSession }, rpc: freshRpc },
    cookies: () => [NEW_COOKIE],
  }),
}))

// The response's cookies; `log` records the order of revoke and set.
let log: string[] = []
const cookieSet = vi.fn((name: string) => log.push(`set ${name}`))
vi.mock('next/headers', () => ({
  cookies: async () => ({ set: cookieSet }),
}))
// redirect() throws in Next; the thrown URL is what the test reads.
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))

const { startGuestDemo } = await import('./actions')

const GROUP = '11111111-1111-4111-8111-111111111111'
const OLD_GROUP = '22222222-2222-4222-8222-222222222222'
const GUEST = { sub: 'guest-1', session_id: 'sess-1', is_anonymous: true }
const seeded = (id = GROUP) => ({
  data: [{ group_id: id, sample_id: 'grp_japan_2024' }],
  error: null,
})

type Fields = Record<string, string | string[]>
function form(fields: Fields) {
  const data = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    for (const value of [v].flat()) data.append(k, value)
  }
  return data
}
const TOKENS = { access_token: 'acc', refresh_token: 'ref' }
const startForm = (extra: Fields = {}) =>
  form({
    mode: 'start',
    seen_user: 'none',
    seen_session: 'none',
    ...TOKENS,
    ...extra,
  })
const freshForm = (extra: Fields = {}) =>
  form({
    mode: 'fresh',
    seen_user: 'guest-1',
    seen_session: 'sess-1',
    ...TOKENS,
    ...extra,
  })
const seedForm = () =>
  form({ mode: 'seed', seen_user: 'guest-1', seen_session: 'sess-1' })
const run = (data: FormData) =>
  startGuestDemo({ error: null }, data).catch((e: Error) => e.message)

const signedIn = (claims: Record<string, unknown> | null) =>
  getClaims.mockResolvedValue({ data: claims ? { claims } : null, error: null })
const authSays = (user: Record<string, unknown> | null, error?: unknown) =>
  getUser.mockResolvedValue({ data: { user }, error: error ?? null })
const newGuestIs = (user: Record<string, unknown> | null, error?: unknown) =>
  setSession.mockResolvedValue({
    data: { user, session: user ? {} : null },
    error: error ?? null,
  })

const nothingReplaced = () => {
  expect(signOut).not.toHaveBeenCalled()
  expect(cookieSet).not.toHaveBeenCalled()
}

beforeEach(() => {
  log = []
  getClaims.mockReset()
  signedIn(null)
  getUser.mockReset()
  authSays(null, new AuthSessionMissingError())
  signOut.mockReset().mockImplementation(async () => {
    log.push('revoke old')
    return { error: null }
  })
  currentRpc.mockReset().mockResolvedValue(seeded(OLD_GROUP))
  setSession.mockReset()
  newGuestIs({ id: 'guest-2', is_anonymous: true })
  freshRpc.mockReset().mockResolvedValue(seeded())
  cookieSet.mockClear()
})

describe('start: nobody signed in', () => {
  it('verifies the browser’s tokens, seeds, then sets the session', async () => {
    expect(await run(startForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(setSession).toHaveBeenCalledWith({
      access_token: 'acc',
      refresh_token: 'ref',
    })
    expect(freshRpc).toHaveBeenCalledWith('seed_guest')
    expect(cookieSet).toHaveBeenCalledWith('sb-x-auth-token', 'new', {})
    expect(signOut).not.toHaveBeenCalled()
  })

  it('keeps the new guest when the seed fails, so a retry is a plain seed', async () => {
    freshRpc.mockResolvedValue({ data: null, error: { code: 'XX000' } })
    expect(await run(startForm())).toEqual({ error: 'failed' })
    expect(cookieSet).toHaveBeenCalledWith('sb-x-auth-token', 'new', {})

    // The retry, as the new guest the page now shows.
    signedIn(GUEST)
    authSays({ id: 'guest-1', is_anonymous: true })
    currentRpc.mockResolvedValue(seeded())
    setSession.mockClear()
    expect(await run(seedForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(setSession).not.toHaveBeenCalled()
  })

  it('someone signed in since the page rendered: nothing happens', async () => {
    signedIn(GUEST)
    expect(await run(startForm())).toEqual({ error: 'changed' })
    expect(setSession).not.toHaveBeenCalled()
    nothingReplaced()
  })
})

describe('fresh: replace this browser’s guest', () => {
  beforeEach(() => {
    signedIn(GUEST)
    authSays({ id: 'guest-1', is_anonymous: true })
  })

  it('seeds the new guest first, then revokes the old one, then sets cookies', async () => {
    expect(await run(freshForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(freshRpc.mock.invocationCallOrder[0]).toBeLessThan(
      signOut.mock.invocationCallOrder[0],
    )
    expect(log).toEqual(['revoke old', 'set sb-x-auth-token'])
  })

  it.each([
    [
      'the tokens are rejected by Auth',
      () => newGuestIs(null, new AuthApiError('bad jwt', 403, 'bad_jwt')),
    ],
    [
      'the tokens belong to an account',
      () => newGuestIs({ id: 'acct', is_anonymous: false }),
    ],
    [
      'the seed fails',
      () =>
        freshRpc.mockResolvedValue({ data: null, error: { code: 'XX000' } }),
    ],
    [
      'the seed returns no group id',
      () =>
        freshRpc.mockResolvedValue({
          data: [{ group_id: '../x' }],
          error: null,
        }),
    ],
  ])('the old guest stays signed in when %s', async (_, arrange) => {
    arrange()
    expect(await run(freshForm())).toEqual({ error: 'failed' })
    nothingReplaced()
  })

  it('stale claims: Auth says the guest is now an account, so nothing is replaced', async () => {
    authSays({ id: 'guest-1', is_anonymous: false })
    expect(await run(freshForm())).toEqual({ error: 'account' })
    expect(setSession).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it('Auth unreachable is not "no session": nothing is replaced', async () => {
    authSays(null, new AuthRetryableFetchError('fetch failed', 0))
    expect(await run(freshForm())).toEqual({ error: 'unavailable' })
    expect(setSession).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it('a guest Auth no longer knows is treated as changed', async () => {
    authSays(null, new AuthApiError('session gone', 403, 'session_not_found'))
    expect(await run(freshForm())).toEqual({ error: 'changed' })
    nothingReplaced()
  })

  it.each([
    ['another guest', { seen_user: 'guest-0' }],
    ['another session of the same guest', { seen_session: 'sess-0' }],
    ['nobody', { seen_user: 'none', seen_session: 'none' }],
  ])('a stale tab that showed %s changes nothing', async (_, seen) => {
    expect(await run(freshForm(seen))).toEqual({ error: 'changed' })
    expect(setSession).not.toHaveBeenCalled()
    nothingReplaced()
  })
})

describe('an account session', () => {
  it('a stale guest form never replaces it', async () => {
    // The page showed guest-1; the same browser is now an account.
    signedIn({ sub: 'acct', session_id: 'sess-9', is_anonymous: false })
    authSays({ id: 'acct', is_anonymous: false })
    for (const data of [freshForm(), startForm(), seedForm()]) {
      expect(await run(data)).toEqual({ error: 'changed' })
    }
    nothingReplaced()
  })

  it('a form bound to the account is still refused', async () => {
    signedIn({ sub: 'acct', session_id: 'sess-9', is_anonymous: false })
    authSays({ id: 'acct', is_anonymous: false })
    const bound = { seen_user: 'acct', seen_session: 'sess-9' }
    expect(await run(freshForm(bound))).toEqual({ error: 'account' })
    nothingReplaced()
  })
})

describe('seed: retry for the current guest', () => {
  it('seeds with the guest’s own session, no sign-in', async () => {
    signedIn(GUEST)
    authSays({ id: 'guest-1', is_anonymous: true })
    expect(await run(seedForm())).toBe(`REDIRECT /groups/${OLD_GROUP}`)
    expect(setSession).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it('needs a guest to be signed in', async () => {
    expect(
      await run(
        form({ mode: 'seed', seen_user: 'none', seen_session: 'none' }),
      ),
    ).toEqual({ error: 'changed' })
    expect(currentRpc).not.toHaveBeenCalled()
  })
})

describe('form validation', () => {
  it.each([
    ['a missing mode', { mode: [] }],
    ['a repeated mode', { mode: ['start', 'start'] }],
    ['an unknown mode', { mode: 'reset' }],
    ['a missing seen user', { seen_user: [] }],
    ['a repeated seen session', { seen_session: ['none', 'none'] }],
    ['a missing access token', { access_token: [] }],
    ['a repeated refresh token', { refresh_token: ['a', 'b'] }],
  ] as [string, Fields][])(
    '%s is rejected before anything runs',
    async (_, bad) => {
      expect(await run(startForm(bad))).toEqual({ error: 'failed' })
      expect(getClaims).not.toHaveBeenCalled()
      expect(setSession).not.toHaveBeenCalled()
    },
  )
})

it('a failed cookie write surfaces as an error', async () => {
  cookieSet.mockImplementationOnce(() => {
    throw new Error('cookies() write failed')
  })
  expect(await run(startForm())).toEqual({ error: 'failed' })
})
