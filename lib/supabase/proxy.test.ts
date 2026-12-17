// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type SetAll = (
  cookies: { name: string; value: string; options: object }[],
  headers: Record<string, string>,
) => void

const getClaims = vi.fn()
const getUser = vi.fn()
const refreshSession = vi.fn()
let setAll: SetAll | undefined
vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(
    (_url: string, _key: string, opts: { cookies: { setAll: SetAll } }) => {
      setAll = opts.cookies.setAll
      return { auth: { getClaims, getUser, refreshSession } }
    },
  ),
}))

const { updateSession } = await import('./proxy')
const { createServerClient } = await import('@supabase/ssr')

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54621',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
}
const PROTECTED = ['/groups']

function request(path: string, cookie?: string) {
  return new NextRequest(`https://split.example${path}`, {
    headers: cookie ? { cookie } : {},
  })
}

beforeEach(() => {
  setAll = undefined
  // Auth agrees with the JWT unless a test says otherwise.
  getUser.mockReset().mockImplementation(async () => {
    const claims = (await getClaims.mock.results.at(-1)?.value)?.data?.claims
    return { data: { user: claims ?? null }, error: null }
  })
  refreshSession.mockReset().mockResolvedValue({ error: null })
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
})

afterEach(() => vi.unstubAllEnvs())

describe('updateSession', () => {
  it('skips Supabase for a visitor with no session cookie', async () => {
    const res = await updateSession(request('/'), PROTECTED)
    expect(createServerClient).not.toHaveBeenCalled()
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('redirects a visitor with no session away from a protected route', async () => {
    const res = await updateSession(request('/groups/a?tab=x'), PROTECTED)
    expect(createServerClient).not.toHaveBeenCalled()
    expect(res.status).toBe(307)
    const to = new URL(res.headers.get('location')!)
    expect(to.pathname).toBe('/sign-in')
    expect(to.searchParams.get('next')).toBe('/groups/a?tab=x')
  })

  it('lets a signed-in user through and writes refreshed cookies', async () => {
    getClaims.mockImplementation(async () => {
      setAll!([{ name: 'sb-x-auth-token', value: 'new', options: {} }], {
        'Cache-Control': 'private, no-store',
      })
      return { data: { claims: { sub: 'u1' } }, error: null }
    })
    const res = await updateSession(
      request('/groups/a', 'sb-x-auth-token=old'),
      PROTECTED,
    )
    expect(res.status).toBe(200)
    expect(res.cookies.get('sb-x-auth-token')?.value).toBe('new')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
  })

  it('redirects to the canonical origin in production', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    const res = await updateSession(request('/groups/a'), PROTECTED)
    expect(new URL(res.headers.get('location')!).origin).toBe(
      'https://split.avi-koenig.dev',
    )
  })

  it('redirects when the cookie holds no valid session, keeping cleared cookies', async () => {
    getClaims.mockImplementation(async () => {
      setAll!([{ name: 'sb-x-auth-token', value: '', options: {} }], {
        Expires: '0',
      })
      return { data: null, error: new Error('invalid') }
    })
    const res = await updateSession(
      request('/groups/a', 'sb-x-auth-token=stale'),
      PROTECTED,
    )
    expect(res.status).toBe(307)
    expect(res.cookies.get('sb-x-auth-token')?.value).toBe('')
    // The redirect keeps @supabase/ssr's headers and is never cacheable.
    expect(res.headers.get('expires')).toBe('0')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
  })

  it.each([
    ['a network failure', { name: 'AuthRetryableFetchError', status: 0 }],
    ['an Auth server fault', { name: 'AuthApiError', status: 503 }],
    ['a rate limit', { name: 'AuthApiError', status: 429 }],
    ['a request timeout', { name: 'AuthApiError', status: 408 }],
  ])(
    'on a protected route, %s is a retryable 503, not a sign-in redirect',
    async (_, error) => {
      getClaims.mockResolvedValue({ data: null, error })
      const res = await updateSession(
        request('/groups', 'sb-x-auth-token=valid'),
        PROTECTED,
      )
      // Not authorised (no page), not signed out (no redirect).
      expect(res.status).toBe(503)
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('retry-after')).toBe('5')
      expect(res.headers.get('cache-control')).toMatch(/no-store/)
      expect(await res.text()).toMatch(/couldn’t check your sign-in/i)
    },
  )

  it.each([
    ['an invalid token', { name: 'AuthInvalidJwtError', status: 400 }],
    [
      'a revoked refresh token',
      { name: 'AuthApiError', status: 400, code: 'refresh_token_not_found' },
    ],
  ])('on a protected route, %s still goes to sign-in', async (_, error) => {
    getClaims.mockResolvedValue({ data: null, error })
    const res = await updateSession(
      request('/groups', 'sb-x-auth-token=stale'),
      PROTECTED,
    )
    expect(res.status).toBe(307)
  })

  it('does not redirect a public route when the session is invalid', async () => {
    getClaims.mockResolvedValue({ data: null, error: new Error('invalid') })
    const res = await updateSession(
      request('/', 'sb-x-auth-token=stale'),
      PROTECTED,
    )
    expect(res.status).toBe(200)
  })
  describe('"/" for an account goes to its groups (#130)', () => {
    const signedIn = (path: string, method = 'GET') =>
      new NextRequest(`https://split.example${path}`, {
        method,
        headers: { cookie: 'sb-x-auth-token=valid' },
      })
    const as = (claims: object | null) =>
      getClaims.mockResolvedValue({ data: claims && { claims }, error: null })

    it('redirects a permanent account, uncached, keeping refreshed cookies', async () => {
      getClaims.mockImplementation(async () => {
        setAll!([{ name: 'sb-x-auth-token', value: 'new', options: {} }], {})
        return { data: { claims: { sub: 'u1', is_anonymous: false } } }
      })
      const res = await updateSession(signedIn('/'), PROTECTED)
      expect(res.status).toBe(307)
      expect(new URL(res.headers.get('location')!).pathname).toBe('/groups')
      expect(res.cookies.get('sb-x-auth-token')?.value).toBe('new')
      expect(res.headers.get('cache-control')).toBe('private, no-store')
    })

    it.each([
      // A converted guest's amr keeps "anonymous": only the flag counts.
      ['a guest', { sub: 'u1', is_anonymous: true }],
      ['claims without the flag', { sub: 'u1' }],
      ['a non-boolean flag', { sub: 'u1', is_anonymous: 'false' }],
      ['no verified session', null],
    ])('leaves the landing page to %s', async (_, claims) => {
      as(claims)
      const res = await updateSession(signedIn('/'), PROTECTED)
      expect(res.status).toBe(200)
    })

    it.each([
      ['another public page', '/privacy', 'GET'],
      ['a Server Action POST to "/"', '/', 'POST'],
    ])('leaves %s alone', async (_, path, method) => {
      as({ sub: 'u1', is_anonymous: false })
      const res = await updateSession(signedIn(path, method), PROTECTED)
      expect(res.status).toBe(200)
    })

    it('the password gate still comes first', async () => {
      as({
        sub: 'u1',
        is_anonymous: false,
        user_metadata: { password_pending: true },
      })
      const res = await updateSession(signedIn('/'), PROTECTED)
      const to = new URL(res.headers.get('location')!)
      expect(to.pathname + to.search).toBe('/update-password?welcome=1')
    })
  })

  describe('an account that must still set a password (#18, D6)', () => {
    const claims = (over: object) => ({
      sub: 'u1',
      is_anonymous: false,
      user_metadata: { password_pending: true },
      ...over,
    })
    const signedIn = (path: string, method = 'GET') =>
      new NextRequest(`https://split.example${path}`, {
        method,
        headers: { cookie: 'sb-x-auth-token=valid' },
      })

    it('sends any page to the password page, keeping refreshed cookies', async () => {
      getClaims.mockImplementation(async () => {
        setAll!([{ name: 'sb-x-auth-token', value: 'new', options: {} }], {
          'Cache-Control': 'private, no-store',
        })
        return { data: { claims: claims({}) }, error: null }
      })
      for (const path of ['/', '/groups/a']) {
        const res = await updateSession(signedIn(path), PROTECTED)
        expect(res.status).toBe(307)
        const to = new URL(res.headers.get('location')!)
        expect(to.pathname + to.search).toBe('/update-password?welcome=1')
        expect(res.cookies.get('sb-x-auth-token')?.value).toBe('new')
        expect(res.headers.get('cache-control')).toBe('private, no-store')
      }
    })

    it.each(['/update-password?welcome=1', '/auth/confirm', '/privacy'])(
      'lets %s through',
      async (path) => {
        getClaims.mockResolvedValue({
          data: { claims: claims({}) },
          error: null,
        })
        const res = await updateSession(signedIn(path), PROTECTED)
        expect(res.status).toBe(200)
      },
    )

    it('lets a Server Action POST through (sign-out)', async () => {
      getClaims.mockResolvedValue({ data: { claims: claims({}) }, error: null })
      const res = await updateSession(signedIn('/groups/a', 'POST'), PROTECTED)
      expect(res.status).toBe(200)
    })

    it('a stale JWT (the password is saved, Auth says no flag): refreshes and lets through', async () => {
      getClaims.mockResolvedValue({ data: { claims: claims({}) }, error: null })
      getUser.mockResolvedValue({
        data: { user: { id: 'u1', is_anonymous: false, user_metadata: {} } },
        error: null,
      })
      refreshSession.mockImplementation(async () => {
        setAll!([{ name: 'sb-x-auth-token', value: 'fresh', options: {} }], {})
        return { error: null }
      })
      const res = await updateSession(signedIn('/groups/a'), PROTECTED)
      expect(res.status).toBe(200)
      expect(res.cookies.get('sb-x-auth-token')?.value).toBe('fresh')
    })

    it('Auth unreachable checking the flag: the gate holds', async () => {
      getClaims.mockResolvedValue({ data: { claims: claims({}) }, error: null })
      getUser.mockResolvedValue({
        data: { user: null },
        error: { name: 'AuthRetryableFetchError', status: 0 },
      })
      const res = await updateSession(signedIn('/groups/a'), PROTECTED)
      expect(res.status).toBe(307)
      expect(refreshSession).not.toHaveBeenCalled()
    })

    it('only asks Auth when the JWT carries the flag', async () => {
      getClaims.mockResolvedValue({
        data: { claims: claims({ user_metadata: {} }) },
        error: null,
      })
      await updateSession(signedIn('/groups/a'), PROTECTED)
      expect(getUser).not.toHaveBeenCalled()
    })

    it.each([
      ['a guest', { is_anonymous: true }],
      [
        'an account whose flag is cleared',
        { user_metadata: { password_pending: null } },
      ],
    ])('never gates %s', async (_, over) => {
      getClaims.mockResolvedValue({
        data: { claims: claims(over) },
        error: null,
      })
      const res = await updateSession(signedIn('/groups/a'), PROTECTED)
      expect(res.status).toBe(200)
    })
  })
})
