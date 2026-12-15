// @vitest-environment node
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type SetAll = (
  cookies: { name: string; value: string; options: object }[],
  headers: Record<string, string>,
) => void

const getClaims = vi.fn()
let setAll: SetAll | undefined
vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(
    (_url: string, _key: string, opts: { cookies: { setAll: SetAll } }) => {
      setAll = opts.cookies.setAll
      return { auth: { getClaims } }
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
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
})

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

  it('redirects when the cookie holds no valid session, keeping cleared cookies', async () => {
    getClaims.mockImplementation(async () => {
      setAll!([{ name: 'sb-x-auth-token', value: '', options: {} }], {})
      return { data: null, error: new Error('invalid') }
    })
    const res = await updateSession(
      request('/groups/a', 'sb-x-auth-token=stale'),
      PROTECTED,
    )
    expect(res.status).toBe(307)
    expect(res.cookies.get('sb-x-auth-token')?.value).toBe('')
  })

  it('does not redirect a public route when the session is invalid', async () => {
    getClaims.mockResolvedValue({ data: null, error: new Error('invalid') })
    const res = await updateSession(
      request('/', 'sb-x-auth-token=stale'),
      PROTECTED,
    )
    expect(res.status).toBe(200)
  })
})
