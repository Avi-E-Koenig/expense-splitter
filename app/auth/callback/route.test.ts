// @vitest-environment node
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const exchangeCodeForSession = vi.fn()
const apply = vi.fn(<T extends NextResponse>(res: T) => {
  res.cookies.set('sb-x-auth-token', 'session')
  return res
})
vi.mock('@/lib/supabase/server', () => ({
  createRouteClient: () => ({
    supabase: { auth: { exchangeCodeForSession } },
    apply,
  }),
}))

const { GET } = await import('./route')

const HASH = 'pkce_' + 'a1'.repeat(28)

async function get(query: string) {
  const res = await GET(
    new NextRequest(`https://split.example/auth/callback${query}`),
  )
  expect(res.status).toBe(303)
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  const to = new URL(res.headers.get('location')!)
  expect(to.origin).toBe('https://split.example')
  return { to, res }
}

beforeEach(() => {
  exchangeCodeForSession.mockResolvedValue({ error: null })
})
afterEach(() => vi.unstubAllEnvs())

describe('GET /auth/callback', () => {
  it('exchanges a PKCE code, sets the session and goes to next', async () => {
    const { to, res } = await get('?code=abc&next=%2Fgroups%2Fx%3Ftab%3D1')
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc')
    expect(to.pathname + to.search).toBe('/groups/x?tab=1')
    expect(res.cookies.get('sb-x-auth-token')?.value).toBe('session')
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
      const { to, res } = await get('?code=abc&next=%2Fgroups')
      expect(to.pathname).toBe('/sign-in')
      expect(to.searchParams.get('next')).toBe('/groups')
      expect(res.cookies.getAll()).toEqual([])
    }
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
