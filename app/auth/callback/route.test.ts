// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type GoogleFlow, sealGoogleFlow } from '@/lib/auth/google-flow'

type Write = { name: string; value: string; options: object }
type SetAll = (cookies: Write[], headers: Record<string, string>) => void
// The real cookie queue (sessionCookies); the mocked exchange writes to it
// the way supabase-js would.
const exchangeCodeForSession =
  vi.fn<(code: string, options: unknown, setAll: SetAll) => unknown>()
// The Google round trip (#18 part B, D4: mocked Auth).
const adminSignOut = vi.fn()
const updateUser = vi.fn<(attrs: unknown, setAll: SetAll) => unknown>()
const refreshSession = vi.fn<(setAll: SetAll) => unknown>()
vi.mock('@/lib/supabase/server', async () => {
  const { sessionCookies } = await import('@/lib/supabase/cookies')
  return {
    createRouteClient: (request: NextRequest) => {
      const session = sessionCookies(request)
      return {
        supabase: {
          auth: {
            exchangeCodeForSession: (code: string, options?: unknown) =>
              exchangeCodeForSession(code, options, session.methods.setAll),
            admin: { signOut: adminSignOut },
            updateUser: (attrs: unknown) =>
              updateUser(attrs, session.methods.setAll),
            refreshSession: () => refreshSession(session.methods.setAll),
          },
        },
        apply: session.apply,
      }
    },
  }
})

const VERIFIER = 'sb-x-auth-token-flow-f1-code-verifier'
const removed = (name: string): Write => ({
  name,
  value: '',
  options: { maxAge: 0 },
})

const { GET } = await import('./route')

const HASH = 'pkce_' + 'a1'.repeat(28)

/** Names of cookies a response expires (Max-Age=0, Path=/). */
const expired = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((h) => /; Path=\/(;|$)/.test(h) && /Max-Age=0/.test(h))
    .map((h) => h.slice(0, h.indexOf('=')))

async function get(query: string, cookie?: string) {
  const res = await GET(
    new NextRequest(`https://split.example/auth/callback${query}`, {
      headers: cookie ? { cookie } : {},
    }),
  )
  expect(res.status).toBe(303)
  // Every branch: never stored by a shared cache.
  const cache = res.headers.get('cache-control') ?? ''
  expect(cache).toMatch(/(^|, )private(,|$)/)
  expect(cache).toMatch(/(^|, )no-store(,|$)/)
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  const to = new URL(res.headers.get('location')!)
  expect(to.origin).toBe('https://split.example')
  return { to, res }
}

beforeEach(() => {
  exchangeCodeForSession
    .mockReset()
    .mockImplementation(async (_, _o, setAll) => {
      setAll(
        [
          { name: 'sb-x-auth-token', value: 'session', options: {} },
          removed(VERIFIER),
        ],
        {},
      )
      return { error: null }
    })
})
afterEach(() => vi.unstubAllEnvs())

describe('GET /auth/callback', () => {
  it('exchanges a PKCE code, sets the session and goes to next', async () => {
    const { to, res } = await get('?code=abc&next=%2Fgroups%2Fx%3Ftab%3D1')
    expect(exchangeCodeForSession).toHaveBeenCalledWith(
      'abc',
      undefined,
      expect.any(Function),
    )
    expect(to.pathname + to.search).toBe('/groups/x?tab=1')
    expect(res.cookies.get('sb-x-auth-token')?.value).toBe('session')
  })

  it('a reset (PKCE flow marked recovery) lands on /update-password', async () => {
    exchangeCodeForSession.mockResolvedValueOnce({
      data: { redirectType: 'recovery' },
      error: null,
    })
    const { to } = await get('?code=abc&next=%2Fgroups')
    expect(to.pathname).toBe('/update-password')
  })

  it('ignores a caller-supplied type=recovery on a code', async () => {
    const { to } = await get('?code=abc&type=recovery')
    expect(to.pathname).toBe('/')
  })

  it('goes home when next is unsafe', async () => {
    for (const next of ['//evil.example', 'https://evil.example', '/a/..//e']) {
      const { to } = await get(`?code=abc&next=${encodeURIComponent(next)}`)
      expect(to.pathname).toBe('/')
    }
  })

  it('never verifies a token_hash on GET: forwards it to /auth/confirm', async () => {
    const { to, res } = await get(
      `?token_hash=${HASH}&type=signup&next=%2Fgroups`,
    )
    expect(to.pathname).toBe('/auth/confirm')
    expect(Object.fromEntries(to.searchParams)).toEqual({
      token_hash: HASH,
      type: 'signup',
      next: '/groups',
    })
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
    expect(res.cookies.getAll()).toEqual([])
  })

  it.each([
    ['no code or token', ''],
    ['an error from Supabase', '?error=access_denied&error_code=otp_expired'],
    ['both a code and a token', `?code=abc&token_hash=${HASH}&type=signup`],
    ['a repeated code', '?code=a&code=b'],
    ['an unknown type', `?token_hash=${HASH}&type=magiclink`],
  ])('sends %s to /sign-in?error=link', async (_name, query) => {
    const { to } = await get(query)
    expect(to.pathname).toBe('/sign-in')
    expect([...to.searchParams]).toEqual([['error', 'link']])
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
  })

  it('maps a failed or throwing exchange to the error, keeping next', async () => {
    exchangeCodeForSession.mockResolvedValueOnce({ error: new Error('bad') })
    exchangeCodeForSession.mockRejectedValueOnce(new Error('network'))
    for (let i = 0; i < 2; i++) {
      const { to } = await get('?code=abc&next=%2Fgroups')
      expect(to.pathname).toBe('/sign-in')
      expect(to.searchParams.get('next')).toBe('/groups')
    }
  })

  it('on failure, clears the spent PKCE verifier but never the session', async () => {
    // supabase-js removes the verifier after a failed exchange; a refresh
    // of an existing session may be queued too, and must not apply.
    exchangeCodeForSession.mockImplementationOnce(async (_, _o, setAll) => {
      setAll(
        [
          { name: 'sb-x-auth-token', value: 'other', options: {} },
          removed(VERIFIER),
          removed('sb-x-auth-token-flows-code-verifier'),
        ],
        {},
      )
      return { error: new Error('bad') }
    })
    const { res } = await get('?code=abc')
    expect(res.cookies.getAll().map((c) => [c.name, c.value])).toEqual([
      [VERIFIER, ''],
      ['sb-x-auth-token-flows-code-verifier', ''],
    ])
  })

  it('on failure, expires the request’s verifier cookies itself', async () => {
    // @supabase/ssr buffers the removal until an auth event, and a failed
    // exchange emits none: nothing reaches setAll.
    exchangeCodeForSession.mockResolvedValueOnce({ error: new Error('bad') })
    const { res } = await get(
      '?code=abc',
      'sb-x-auth-token-code-verifier=v; sb-x-auth-token=s',
    )
    expect(expired(res)).toEqual(['sb-x-auth-token-code-verifier'])
    expect(res.cookies.get('sb-x-auth-token')).toBeUndefined()
  })

  it('redirects to the canonical origin in production', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    const res = await GET(
      new NextRequest('https://other-host.example/auth/callback'),
    )
    expect(new URL(res.headers.get('location')!).origin).toBe(
      'https://split.avi-koenig.dev',
    )
  })
})

describe('GET /auth/callback, Google (#18 part B)', () => {
  const GUEST = '5b0b6b9e-8f1c-4a57-9d3e-2f4a1c0e7b11'
  const OTHER = '0f0e0d0c-0b0a-4908-8706-050403020100'
  const FLOW = '0123456789abcdef0123456789abcdef'
  const SLOT = `sb-x-auth-token-flow-${FLOW}-code-verifier`
  const SLOT_VALUE = 'base64-dmVyaWZpZXI'
  const LINK_FLOW: GoogleFlow = {
    mode: 'link',
    guest: GUEST,
    next: '/groups/g1',
    flow: FLOW,
  }
  const SIGN_IN_FLOW: GoogleFlow = {
    mode: 'sign-in',
    next: '/groups/x',
    flow: FLOW,
  }
  // The browser's cookies: the guest's session, the flow's verifier and
  // the sealed record (or any raw value for the record).
  const jar = (record: string) =>
    [
      `es-google-flow=${encodeURIComponent(record)}`,
      `${SLOT}=${SLOT_VALUE}`,
      'sb-x-auth-token=guest',
    ].join('; ')
  const LINK = jar(sealGoogleFlow(LINK_FLOW, SLOT_VALUE))
  const SIGN_IN = jar(sealGoogleFlow(SIGN_IN_FLOW, SLOT_VALUE))
  const session = { access_token: 'new-at', refresh_token: 'new-rt' }
  const refreshed = { access_token: 'fresh-at', refresh_token: 'fresh-rt' }
  const converted = { id: GUEST, is_anonymous: false, user_metadata: {} }
  let errorLog: ReturnType<typeof vi.spyOn>

  const exchangedAs = (user: Record<string, unknown>) =>
    exchangeCodeForSession.mockImplementation(async (_, _o, setAll) => {
      setAll(
        [
          { name: 'sb-x-auth-token', value: 'converted', options: {} },
          removed(SLOT),
        ],
        {},
      )
      return { data: { session, user }, error: null }
    })
  const refreshesAs = (result: unknown) =>
    refreshSession.mockImplementation(async (setAll) => {
      setAll([{ name: 'sb-x-auth-token', value: 'refreshed', options: {} }], {})
      return result
    })
  const cookieValues = (res: Response) =>
    Object.fromEntries(
      res.headers.getSetCookie().map((h) => {
        const [pair] = h.split(';')
        const i = pair.indexOf('=')
        return [pair.slice(0, i), pair.slice(i + 1)]
      }),
    )
  /** The flow cookie is deleted with its own path, whatever the outcome. */
  const flowCookieDeleted = (res: Response) => {
    const header = res.headers
      .getSetCookie()
      .filter((h) => h.startsWith('es-google-flow='))
    expect(header).toHaveLength(1)
    expect(header[0]).toMatch(/^es-google-flow=;/)
    expect(header[0]).toMatch(/; Path=\/auth\/callback(;|$)/)
    expect(header[0]).toMatch(/; Max-Age=0(;|$)/)
  }
  /** Refused: nothing but the flow cookie and the verifier change. */
  const refusedCleanly = (res: Response) => {
    flowCookieDeleted(res)
    expect(expired(res)).toEqual([SLOT])
    expect(cookieValues(res)['sb-x-auth-token']).toBeUndefined()
  }

  beforeEach(() => {
    adminSignOut.mockReset().mockResolvedValue({ error: null })
    updateUser.mockReset().mockResolvedValue({ error: null })
    refreshesAs({ data: { session: refreshed, user: converted }, error: null })
    exchangedAs(converted)
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => errorLog.mockRestore())

  it('a sign-in exchanges with its own flow id and keeps the session', async () => {
    const { to, res } = await get('?code=abc', SIGN_IN)
    expect(exchangeCodeForSession).toHaveBeenCalledWith(
      'abc',
      { flowId: FLOW },
      expect.any(Function),
    )
    expect(to.pathname).toBe('/groups/x')
    expect(cookieValues(res)['sb-x-auth-token']).toBe('converted')
    flowCookieDeleted(res)
  })

  it('a link for the same guest, refreshed and not anonymous, keeps the refreshed session', async () => {
    const { to, res } = await get('?code=abc', LINK)
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(updateUser).not.toHaveBeenCalled()
    expect(adminSignOut).not.toHaveBeenCalled()
    expect(to.pathname).toBe('/groups/g1')
    expect(cookieValues(res)['sb-x-auth-token']).toBe('refreshed')
    flowCookieDeleted(res)
  })

  it('a link clears password_pending (D6) before the refresh', async () => {
    exchangedAs({ ...converted, user_metadata: { password_pending: true } })
    const { to } = await get('?code=abc', LINK)
    expect(updateUser).toHaveBeenCalledWith(
      { data: { password_pending: null } },
      expect.any(Function),
    )
    expect(updateUser.mock.invocationCallOrder[0]).toBeLessThan(
      refreshSession.mock.invocationCallOrder[0],
    )
    expect(to.pathname).toBe('/groups/g1')
  })

  it('a flag that can’t be cleared still keeps the saved account', async () => {
    exchangedAs({ ...converted, user_metadata: { password_pending: true } })
    updateUser.mockRejectedValue(new Error('network'))
    const { to, res } = await get('?code=abc', LINK)
    expect(to.pathname).toBe('/groups/g1')
    expect(cookieValues(res)['sb-x-auth-token']).toBe('refreshed')
  })

  it.each([
    ['another user', { id: OTHER, is_anonymous: false }],
    ['a user still anonymous', { id: GUEST, is_anonymous: true }],
    ['a user with no anonymity flag', { id: GUEST }],
  ])(
    'an exchange that returns %s: revoked, never written',
    async (_n, user) => {
      exchangedAs(user)
      const { to, res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledWith('new-at', 'local')
      expect(refreshSession).not.toHaveBeenCalled()
      expect(to.pathname + to.search).toBe('/sign-up?google=failed')
      refusedCleanly(res)
    },
  )

  it.each([
    [
      'another user',
      {
        data: { session: refreshed, user: { id: OTHER, is_anonymous: false } },
        error: null,
      },
      'fresh-at',
    ],
    [
      'an anonymous user',
      {
        data: { session: refreshed, user: { id: GUEST, is_anonymous: true } },
        error: null,
      },
      'fresh-at',
    ],
    [
      'an error',
      {
        data: { session: null, user: null },
        error: { name: 'AuthApiError', status: 400 },
      },
      'new-at',
    ],
    [
      'no session',
      { data: { session: null, user: converted }, error: null },
      'new-at',
    ],
  ])(
    'a refresh that returns %s: revoked, never written',
    async (_n, result, token) => {
      refreshesAs(result)
      const { to, res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledWith(token, 'local')
      expect(to.pathname + to.search).toBe('/sign-up?google=failed')
      refusedCleanly(res)
    },
  )

  it('a refresh that throws: revoked, never written', async () => {
    refreshSession.mockRejectedValue(new Error('network'))
    const { res } = await get('?code=abc', LINK)
    expect(adminSignOut).toHaveBeenCalledWith('new-at', 'local')
    refusedCleanly(res)
  })

  describe('revoking a refused session', () => {
    beforeEach(() => {
      exchangedAs({ id: OTHER, is_anonymous: false })
    })

    it('retries a transient error, a bounded number of times, then logs without the token', async () => {
      adminSignOut.mockResolvedValue({
        error: { name: 'AuthRetryableFetchError', status: 0 },
      })
      const { res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledTimes(3)
      expect(errorLog).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/new-at|fresh-at/)
      refusedCleanly(res)
    })

    it('retries a thrown error too', async () => {
      adminSignOut
        .mockRejectedValueOnce(new Error('socket hang up'))
        .mockResolvedValueOnce({ error: null })
      const { res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledTimes(2)
      expect(errorLog).not.toHaveBeenCalled()
      refusedCleanly(res)
    })

    it('stops at an error that won’t change, and logs it', async () => {
      adminSignOut.mockResolvedValue({
        error: { name: 'AuthApiError', status: 403, code: 'bad_jwt' },
      })
      const { res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledTimes(1)
      expect(errorLog).toHaveBeenCalledWith(expect.any(String), {
        name: 'AuthApiError',
        code: 'bad_jwt',
        status: 403,
      })
      refusedCleanly(res)
    })

    it('always throwing: bounded, logged, guest kept', async () => {
      adminSignOut.mockRejectedValue(new Error('down'))
      const { res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledTimes(3)
      expect(errorLog).toHaveBeenCalledTimes(1)
      refusedCleanly(res)
    })
  })

  it.each([
    ['identity_already_exists', 'taken'],
    ['email_exists', 'email'],
  ])(
    'a refused link (%s) returns to the guest’s page as %s',
    async (code, outcome) => {
      const { to, res } = await get(
        `?error=invalid_request&error_code=${code}&error_description=Identity+is+already+linked`,
        LINK,
      )
      expect(to.pathname + to.search).toBe(`/sign-up?google=${outcome}`)
      expect(exchangeCodeForSession).not.toHaveBeenCalled()
      refusedCleanly(res)
    },
  )

  it.each([
    ['a cancel at Google', '?error=access_denied&error_description=denied'],
    ['a repeated code', '?code=a&code=b'],
    ['no code', ''],
    [
      'a repeated error code',
      '?error=x&error_code=email_exists&error_code=email_exists',
    ],
  ])('%s changes nothing', async (_n, query) => {
    const { to, res } = await get(query, LINK)
    expect(to.pathname + to.search).toBe('/sign-up?google=failed')
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
    refusedCleanly(res)
  })

  it('a sign-in whose exchange fails returns to /sign-in, session untouched', async () => {
    // No auth event: @supabase/ssr never passes the verifier's removal on.
    exchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: new Error('bad'),
    })
    const { to, res } = await get('?code=abc', SIGN_IN)
    expect(to.pathname + to.search).toBe('/sign-in?google=failed')
    refusedCleanly(res)
  })

  const tampered = (flow: GoogleFlow, edit: Record<string, unknown>) =>
    jar(
      JSON.stringify({
        ...JSON.parse(sealGoogleFlow(flow, SLOT_VALUE)),
        ...edit,
      }),
    )
  it.each([
    ['unreadable', jar('{bad')],
    [
      'a link edited into a sign-in',
      tampered(LINK_FLOW, { mode: 'sign-in', guest: undefined }),
    ],
    ['another guest', tampered(LINK_FLOW, { guest: OTHER })],
    [
      'sealed under another verifier',
      jar(sealGoogleFlow(LINK_FLOW, 'base64-b3RoZXI')),
    ],
    [
      'without its verifier cookie',
      `es-google-flow=${encodeURIComponent(sealGoogleFlow(LINK_FLOW, SLOT_VALUE))}; ${SLOT}=; sb-x-auth-token=guest`,
    ],
  ])(
    'a flow record that is %s: refused, nothing exchanged',
    async (_n, cookie) => {
      const { to, res } = await get('?code=abc', cookie)
      expect(to.pathname + to.search).toBe('/sign-in?google=failed')
      expect(exchangeCodeForSession).not.toHaveBeenCalled()
      flowCookieDeleted(res)
      expect(cookieValues(res)['sb-x-auth-token']).toBeUndefined()
    },
  )

  it('an email link under a stale flow cookie still goes to /auth/confirm', async () => {
    const { to, res } = await get(`?token_hash=${HASH}&type=signup`, LINK)
    expect(to.pathname).toBe('/auth/confirm')
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
    flowCookieDeleted(res)
    expect(cookieValues(res)['sb-x-auth-token']).toBeUndefined()
  })
})
