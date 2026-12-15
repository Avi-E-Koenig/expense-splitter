// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Write = { name: string; value: string; options: object }
type SetAll = (cookies: Write[], headers: Record<string, string>) => void
// The real cookie queue (sessionCookies); the mocked exchange writes to it
// the way supabase-js would.
const exchangeCodeForSession =
  vi.fn<(code: string, setAll: SetAll) => unknown>()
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

async function get(query: string) {
  const res = await GET(
    new NextRequest(`https://split.example/auth/callback${query}`),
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
