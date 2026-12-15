// @vitest-environment node
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Ordered record of what reached the outside world.
let log: string[] = []

// The request's own session (createActionClient).
const getClaims = vi.fn()
const getUser = vi.fn()
const getSession = vi.fn()
const currentRpc = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({
    auth: { getClaims, getUser, getSession },
    rpc: currentRpc,
  }),
}))

// The detached client that takes the browser's new tokens.
const tokenClaims = vi.fn()
const refreshSession = vi.fn()
const freshRpc = vi.fn()
const revoke = vi.fn()
let newCookies = [{ name: 'sb-x-auth-token', value: 'new', options: {} }]
vi.mock('./handoff', async (original) => ({
  ...(await original<typeof import('./handoff')>()),
  detachedClient: () => ({
    supabase: {
      auth: { getClaims: tokenClaims, refreshSession },
      rpc: freshRpc,
    },
    cookies: () => newCookies,
  }),
  revokeSession: (token: string) => revoke(token),
}))

// The response's cookies, over the request's: a Map, so a test can check
// the final state. `failOn` makes one write throw.
let jar = new Map<string, string>()
let failOn: string | null = null
const cookieSet = vi.fn((name: string, value: string) => {
  if (name === failOn) throw new Error(`cookies() write failed: ${name}`)
  log.push(`set ${name}`)
  jar.set(name, value)
})
const cookieDelete = vi.fn((name: string) => {
  log.push(`delete ${name}`)
  jar.delete(name)
})
vi.mock('next/headers', () => ({
  cookies: async () => ({
    set: cookieSet,
    delete: cookieDelete,
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name)! } : undefined,
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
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

/** The request's session: who the JWT says, and who Auth says. */
function requestIs(
  who: { id: string; session: string; anonymous: boolean } | null,
) {
  getClaims.mockResolvedValue({
    data: who ? { claims: { sub: who.id, session_id: who.session } } : null,
    error: null,
  })
  getUser.mockResolvedValue(
    who
      ? {
          data: { user: { id: who.id, is_anonymous: who.anonymous } },
          error: null,
        }
      : { data: { user: null }, error: new AuthSessionMissingError() },
  )
  getSession.mockResolvedValue({
    data: { session: who ? { access_token: `old-${who.id}` } : null },
  })
}
const GUEST_1 = { id: 'guest-1', session: 'sess-1', anonymous: true }
const ACCOUNT = { id: 'acct', session: 'sess-9', anonymous: false }

/** What the detached client's Auth says about tokens. */
const claimsOf = (sub: string, session: string, anonymous = true) => ({
  data: { claims: { sub, session_id: session, is_anonymous: anonymous } },
  error: null,
})
function newTokensAre(opts: {
  access?: ReturnType<typeof claimsOf> | { data: null; error: unknown }
  refreshed?: { sub: string; session: string; anonymous?: boolean }
  refreshError?: unknown
}) {
  const access = opts.access ?? claimsOf('guest-2', 'sess-2')
  const r = opts.refreshed ?? { sub: 'guest-2', session: 'sess-2' }
  tokenClaims.mockImplementation(async (jwt: string) =>
    jwt === 'acc2' ? claimsOf(r.sub, r.session, r.anonymous ?? true) : access,
  )
  refreshSession.mockResolvedValue(
    opts.refreshError
      ? { data: { session: null, user: null }, error: opts.refreshError }
      : {
          data: {
            session: { access_token: 'acc2' },
            user: { id: r.sub, is_anonymous: r.anonymous ?? true },
          },
          error: null,
        },
  )
}

const nothingReplaced = () => {
  expect(cookieSet).not.toHaveBeenCalled()
  expect(revoke).not.toHaveBeenCalled()
}

beforeEach(() => {
  log = []
  jar = new Map()
  failOn = null
  newCookies = [{ name: 'sb-x-auth-token', value: 'new', options: {} }]
  for (const f of [getClaims, getUser, getSession, tokenClaims, refreshSession])
    f.mockReset()
  requestIs(null)
  newTokensAre({})
  currentRpc.mockReset().mockResolvedValue(seeded(OLD_GROUP))
  freshRpc.mockReset().mockImplementation(async () => {
    log.push('seed new')
    return seeded()
  })
  revoke.mockReset().mockImplementation(async (token: string) => {
    log.push(`revoke ${token}`)
    return true
  })
  cookieSet.mockClear()
  cookieDelete.mockClear()
})

describe('start: nobody signed in', () => {
  it('verifies and exchanges the browser’s tokens, seeds, then sets the session', async () => {
    expect(await run(startForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(tokenClaims).toHaveBeenCalledWith('acc')
    expect(refreshSession).toHaveBeenCalledWith({ refresh_token: 'ref' })
    expect(log).toEqual(['seed new', 'set sb-x-auth-token'])
  })

  it('keeps the new guest when the seed fails, so a retry is a plain seed', async () => {
    freshRpc.mockResolvedValue({ data: null, error: { code: 'XX000' } })
    expect(await run(startForm())).toEqual({ error: 'failed' })
    expect(cookieSet).toHaveBeenCalledWith('sb-x-auth-token', 'new', {})

    // The retry, as the new guest the page now shows.
    requestIs(GUEST_1)
    currentRpc.mockResolvedValue(seeded())
    refreshSession.mockClear()
    expect(await run(seedForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(refreshSession).not.toHaveBeenCalled()
  })

  it('someone signed in since the page rendered: nothing happens', async () => {
    requestIs(GUEST_1)
    expect(await run(startForm())).toEqual({ error: 'changed' })
    expect(refreshSession).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it('an Auth outage while reading the session is not "nobody"', async () => {
    getClaims.mockResolvedValue({
      data: null,
      error: new AuthRetryableFetchError('fetch failed', 0),
    })
    expect(await run(startForm())).toEqual({ error: 'unavailable' })
    expect(tokenClaims).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it.each([
    [
      'rate limited (429)',
      () => new AuthApiError('slow down', 429, 'over_request_rate_limit'),
    ],
    ['a server error (500)', () => new AuthRetryableFetchError('down', 500)],
    [
      'a request timeout (408)',
      () => new AuthApiError('timeout', 408, 'request_timeout'),
    ],
    ['an unknown 4xx', () => new AuthApiError('odd', 400, 'validation_failed')],
  ])(
    'getClaims failing with %s is "unavailable", not nobody',
    async (_, error) => {
      getClaims.mockResolvedValue({ data: null, error: error() })
      expect(await run(startForm())).toEqual({ error: 'unavailable' })
      expect(tokenClaims).not.toHaveBeenCalled()
      nothingReplaced()
    },
  )

  it.each([
    [
      'rate limited (429)',
      () => new AuthApiError('slow down', 429, 'over_request_rate_limit'),
    ],
    ['a server error (500)', () => new AuthRetryableFetchError('down', 500)],
  ])(
    'getUser failing with %s is "unavailable", not nobody',
    async (_, error) => {
      requestIs(GUEST_1)
      getUser.mockResolvedValue({ data: { user: null }, error: error() })
      expect(await run(startForm())).toEqual({ error: 'unavailable' })
      expect(await run(freshForm())).toEqual({ error: 'unavailable' })
      nothingReplaced()
    },
  )

  it.each([
    'refresh_token_not_found',
    'refresh_token_already_used',
    'session_not_found',
    'session_expired',
    'bad_jwt',
    'user_not_found',
  ])(
    'getClaims failing with %s means the session is gone: nobody',
    async (code) => {
      getClaims.mockResolvedValue({
        data: null,
        error: new AuthApiError('gone', code === 'bad_jwt' ? 403 : 400, code),
      })
      expect(await run(startForm())).toBe(`REDIRECT /groups/${GROUP}`)
    },
  )

  it('a session Auth rejects (refresh token gone) does count as nobody', async () => {
    getClaims.mockResolvedValue({
      data: null,
      error: new AuthApiError('gone', 400, 'refresh_token_not_found'),
    })
    expect(await run(startForm())).toBe(`REDIRECT /groups/${GROUP}`)
  })

  it('removes chunks of an older, longer session cookie', async () => {
    jar = new Map([
      ['sb-x-auth-token.0', 'old0'],
      ['sb-x-auth-token.1', 'old1'],
      ['theme', 'dark'],
    ])
    expect(await run(startForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(cookieDelete.mock.calls.map(([n]) => n).sort()).toEqual([
      'sb-x-auth-token.0',
      'sb-x-auth-token.1',
    ])
  })
})

describe('fresh: replace this browser’s guest', () => {
  beforeEach(() => requestIs(GUEST_1))

  it('seeds the new guest, sets its cookies, then revokes the old session by its own token', async () => {
    expect(await run(freshForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(log).toEqual([
      'seed new',
      'set sb-x-auth-token',
      'revoke old-guest-1',
    ])
  })

  it('a failed revoke is logged, and the new session stays', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    revoke.mockResolvedValue(false)
    expect(await run(freshForm())).toBe(`REDIRECT /groups/${GROUP}`)
    expect(cookieSet).toHaveBeenCalledWith('sb-x-auth-token', 'new', {})
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('revoking the replaced guest session failed'),
    )
  })

  it.each([
    [
      'the access token doesn’t verify',
      () =>
        newTokensAre({
          access: {
            data: null,
            error: new AuthApiError('bad', 403, 'bad_jwt'),
          },
        }),
    ],
    [
      'the access token is an account’s',
      () => newTokensAre({ access: claimsOf('acct', 'sess-9', false) }),
    ],
    [
      'the refresh token is rejected',
      () =>
        newTokensAre({
          refreshError: new AuthApiError(
            'used',
            400,
            'refresh_token_already_used',
          ),
        }),
    ],
    [
      'the refresh token belongs to another session',
      () =>
        newTokensAre({ refreshed: { sub: 'guest-2', session: 'sess-other' } }),
    ],
    [
      'the refresh token belongs to another user',
      () => newTokensAre({ refreshed: { sub: 'guest-3', session: 'sess-2' } }),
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

  it('the current guest’s own tokens are refused before any exchange, seed or revoke', async () => {
    newTokensAre({ access: claimsOf('guest-1', 'sess-1') })
    expect(await run(freshForm())).toEqual({ error: 'changed' })
    expect(refreshSession).not.toHaveBeenCalled()
    expect(freshRpc).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it('stale claims: Auth says the guest is now an account, so nothing is replaced', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: 'guest-1', is_anonymous: false } },
      error: null,
    })
    expect(await run(freshForm())).toEqual({ error: 'account' })
    expect(refreshSession).not.toHaveBeenCalled()
    nothingReplaced()
  })

  it('Auth unreachable for getUser is not "no session": nothing is replaced', async () => {
    getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthRetryableFetchError('fetch failed', 0),
    })
    expect(await run(freshForm())).toEqual({ error: 'unavailable' })
    nothingReplaced()
  })

  it('a guest Auth no longer knows is treated as changed', async () => {
    getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthApiError('session gone', 403, 'session_not_found'),
    })
    expect(await run(freshForm())).toEqual({ error: 'changed' })
    nothingReplaced()
  })

  it.each([
    ['another guest', { seen_user: 'guest-0' }],
    ['another session of the same guest', { seen_session: 'sess-0' }],
    ['nobody', { seen_user: 'none', seen_session: 'none' }],
  ])('a stale tab that showed %s changes nothing', async (_, seen) => {
    expect(await run(freshForm(seen))).toEqual({ error: 'changed' })
    expect(refreshSession).not.toHaveBeenCalled()
    nothingReplaced()
  })
})

describe('an account session', () => {
  beforeEach(() => requestIs(ACCOUNT))

  it('a stale guest form never replaces it', async () => {
    for (const data of [freshForm(), startForm(), seedForm()]) {
      expect(await run(data)).toEqual({ error: 'changed' })
    }
    nothingReplaced()
  })

  it('a form bound to the account is still refused', async () => {
    const bound = { seen_user: 'acct', seen_session: 'sess-9' }
    expect(await run(freshForm(bound))).toEqual({ error: 'account' })
    nothingReplaced()
  })
})

describe('seed: retry for the current guest', () => {
  it('seeds with the guest’s own session, no sign-in', async () => {
    requestIs(GUEST_1)
    expect(await run(seedForm())).toBe(`REDIRECT /groups/${OLD_GROUP}`)
    expect(refreshSession).not.toHaveBeenCalled()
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
      expect(tokenClaims).not.toHaveBeenCalled()
    },
  )
})

describe('a failed cookie write', () => {
  it('surfaces as an error, and nothing is revoked', async () => {
    requestIs(GUEST_1)
    failOn = 'sb-x-auth-token'
    expect(await run(freshForm())).toEqual({ error: 'failed' })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('after the first chunk, puts every affected cookie back as it was', async () => {
    requestIs(GUEST_1)
    const before = new Map([
      ['sb-x-auth-token', 'old-session'],
      ['theme', 'dark'],
    ])
    jar = new Map(before)
    newCookies = [
      { name: 'sb-x-auth-token.0', value: 'new0', options: {} },
      { name: 'sb-x-auth-token.1', value: 'new1', options: {} },
    ]
    failOn = 'sb-x-auth-token.1'
    expect(await run(freshForm())).toEqual({ error: 'failed' })
    expect(log).toContain('set sb-x-auth-token.0')
    expect(jar).toEqual(before)
    expect(revoke).not.toHaveBeenCalled()
  })
})
