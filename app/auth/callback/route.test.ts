// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Write = { name: string; value: string; options: object }
type SetAll = (cookies: Write[], headers: Record<string, string>) => void
// The real cookie queue (sessionCookies); the mocked exchange writes to it
// the way supabase-js would.
const exchangeCodeForSession =
  vi.fn<(code: string, setAll: SetAll) => unknown>()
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
            exchangeCodeForSession: (code: string) =>
              exchangeCodeForSession(code, session.methods.setAll),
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

async function get(query: string, cookie?: string) {
  const res = await GET(
    new NextRequest(`https://split.example/auth/callback${query}`, {
      headers: cookie ? { cookie } : {},
    }),
  )
  expect(res.status).toBe(303)
  expect(res.headers.get('cache-control')).toMatch(/(^|, )no-store$/)
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  const to = new URL(res.headers.get('location')!)
  expect(to.origin).toBe('https://split.example')
  return { to, res }
}

beforeEach(() => {
  exchangeCodeForSession.mockReset().mockImplementation(async (_, setAll) => {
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
    exchangeCodeForSession.mockImplementationOnce(async (_, setAll) => {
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
  const flowCookie = (flow: object) =>
    `es-google-flow=${encodeURIComponent(JSON.stringify(flow))}; sb-x-auth-token=guest`
  const LINK = flowCookie({ mode: 'link', guest: GUEST, next: '/groups/g1' })
  const SIGN_IN = flowCookie({ mode: 'sign-in', next: '/groups/x' })
  const session = { access_token: 'new-at', refresh_token: 'new-rt' }

  const exchangedAs = (
    user: Record<string, unknown>,
    cookies: Write[] = [
      { name: 'sb-x-auth-token', value: 'converted', options: {} },
      removed(VERIFIER),
    ],
  ) =>
    exchangeCodeForSession.mockImplementation(async (_, setAll) => {
      setAll(cookies, {})
      return { data: { session, user }, error: null }
    })
  const cookieValues = (
    res: Response & {
      cookies: { getAll(): { name: string; value: string }[] }
    },
  ) => Object.fromEntries(res.cookies.getAll().map((c) => [c.name, c.value]))

  beforeEach(() => {
    adminSignOut.mockReset().mockResolvedValue({ error: null })
    updateUser.mockReset().mockResolvedValue({ error: null })
    refreshSession.mockReset().mockImplementation(async (setAll) => {
      setAll([{ name: 'sb-x-auth-token', value: 'refreshed', options: {} }], {})
      return { error: null }
    })
    exchangedAs({ id: GUEST, is_anonymous: false, user_metadata: {} })
  })

  it('a sign-in keeps the new session and goes to the cookie’s next', async () => {
    const { to, res } = await get('?code=abc', SIGN_IN)
    expect(to.pathname).toBe('/groups/x')
    expect(cookieValues(res)).toMatchObject({
      'sb-x-auth-token': 'converted',
      'es-google-flow': '',
    })
    expect(res.headers.get('cache-control')).toBe('private, no-store')
  })

  it('a link for the same guest, now not anonymous, keeps the session', async () => {
    const { to, res } = await get('?code=abc', LINK)
    expect(to.pathname).toBe('/groups/g1')
    expect(cookieValues(res)['sb-x-auth-token']).toBe('converted')
    expect(adminSignOut).not.toHaveBeenCalled()
    expect(updateUser).not.toHaveBeenCalled()
  })

  it('a link clears password_pending (D6) and refreshes the JWT', async () => {
    exchangedAs({
      id: GUEST,
      is_anonymous: false,
      user_metadata: { password_pending: true },
    })
    const { to, res } = await get('?code=abc', LINK)
    expect(updateUser).toHaveBeenCalledWith(
      { data: { password_pending: null } },
      expect.any(Function),
    )
    expect(refreshSession).toHaveBeenCalled()
    expect(to.pathname).toBe('/groups/g1')
    expect(cookieValues(res)['sb-x-auth-token']).toBe('refreshed')
  })

  it('a link whose flag can’t be cleared still keeps the saved account', async () => {
    exchangedAs({
      id: GUEST,
      is_anonymous: false,
      user_metadata: { password_pending: true },
    })
    updateUser.mockRejectedValue(new Error('network'))
    const { to, res } = await get('?code=abc', LINK)
    expect(refreshSession).not.toHaveBeenCalled()
    expect(to.pathname).toBe('/groups/g1')
    expect(cookieValues(res)['sb-x-auth-token']).toBe('converted')
  })

  it.each([
    ['another user', { id: OTHER, is_anonymous: false }],
    ['a user still anonymous', { id: GUEST, is_anonymous: true }],
    ['a user with no anonymity flag', { id: GUEST }],
  ])(
    'a link that returns %s: revoked, never written, guest kept',
    async (_n, user) => {
      exchangedAs(user)
      const { to, res } = await get('?code=abc', LINK)
      expect(adminSignOut).toHaveBeenCalledWith('new-at', 'local')
      expect(to.pathname + to.search).toBe('/sign-up?google=failed')
      expect(cookieValues(res)).toEqual({
        [VERIFIER]: '',
        'es-google-flow': '',
      })
    },
  )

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
      expect(cookieValues(res)).toEqual({ 'es-google-flow': '' })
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
    expect(cookieValues(res)).toEqual({ 'es-google-flow': '' })
  })

  it('a sign-in that fails returns to /sign-in, session untouched', async () => {
    exchangeCodeForSession.mockImplementationOnce(async (_, setAll) => {
      setAll([removed(VERIFIER)], {})
      return { data: { session: null, user: null }, error: new Error('bad') }
    })
    const { to, res } = await get('?code=abc', SIGN_IN)
    expect(to.pathname + to.search).toBe('/sign-in?google=failed')
    expect(cookieValues(res)).toEqual({ [VERIFIER]: '', 'es-google-flow': '' })
  })

  it('an unreadable flow cookie is cleared and the code handled as before', async () => {
    const { to, res } = await get(
      '?code=abc&next=%2Fgroups',
      'es-google-flow=%7Bbad',
    )
    expect(to.pathname).toBe('/groups')
    expect(cookieValues(res)['es-google-flow']).toBe('')
  })

  it('an email link under a stale flow cookie still goes to /auth/confirm', async () => {
    const { to, res } = await get(`?token_hash=${HASH}&type=signup`, LINK)
    expect(to.pathname).toBe('/auth/confirm')
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
    expect(cookieValues(res)).toEqual({ 'es-google-flow': '' })
  })

  it('a reset code under a stale sign-in cookie still sets a password', async () => {
    exchangeCodeForSession.mockResolvedValueOnce({
      data: { redirectType: 'recovery', session, user: { id: OTHER } },
      error: null,
    })
    const { to } = await get('?code=abc', SIGN_IN)
    expect(to.pathname).toBe('/update-password')
  })
})
