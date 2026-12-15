// @vitest-environment node
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const exchangeCodeForSession = vi.fn()
const verifyOtp = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession, verifyOtp } }),
}))

const { GET } = await import('./route')

async function get(query: string) {
  const res = await GET(
    new NextRequest(`https://split.example/auth/callback${query}`),
  )
  expect(res.status).toBe(303)
  const to = new URL(res.headers.get('location')!)
  expect(to.origin).toBe('https://split.example')
  expect(res.headers.get('cache-control')).toBe('no-store')
  return to
}

beforeEach(() => {
  exchangeCodeForSession.mockResolvedValue({ error: null })
  verifyOtp.mockResolvedValue({ error: null })
})

describe('GET /auth/callback', () => {
  it('exchanges a PKCE code and goes to next', async () => {
    const to = await get('?code=abc&next=%2Fgroups%2Fx%3Ftab%3D1')
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc')
    expect(to.pathname + to.search).toBe('/groups/x?tab=1')
  })

  it('goes home when next is missing or unsafe', async () => {
    expect((await get('?code=abc')).pathname).toBe('/')
    expect((await get('?code=abc&next=%2F%2Fevil.example')).pathname).toBe('/')
    const to = await get('?code=abc&next=https%3A%2F%2Fevil.example')
    expect(to.pathname).toBe('/')
  })

  it.each(['signup', 'email', 'magiclink', 'email_change', 'invite'])(
    'verifies a %s token_hash link and goes to next',
    async (type) => {
      const to = await get(`?token_hash=th&type=${type}&next=%2Fgroups`)
      expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'th', type })
      expect(to.pathname).toBe('/groups')
    },
  )

  it('sends a recovery link to /update-password, whatever next says', async () => {
    for (const q of [
      '?token_hash=th&type=recovery&next=%2Fgroups',
      '?code=abc&type=recovery',
    ]) {
      expect((await get(q)).pathname).toBe('/update-password')
    }
  })

  it('rejects an unknown token type without calling Supabase', async () => {
    const to = await get('?token_hash=th&type=sms')
    expect(verifyOtp).not.toHaveBeenCalled()
    expect(to.pathname).toBe('/sign-in')
    expect(to.searchParams.get('error')).toBe('link')
  })

  it.each([
    ['no code or token', ''],
    [
      'an error from Supabase',
      '?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    ],
  ])('sends %s to /sign-in?error=link', async (_name, query) => {
    const to = await get(query)
    expect(to.pathname).toBe('/sign-in')
    expect([...to.searchParams]).toEqual([['error', 'link']])
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
  })

  it('maps a failed exchange or verification to the same error, keeping next', async () => {
    exchangeCodeForSession.mockResolvedValue({ error: new Error('bad code') })
    verifyOtp.mockResolvedValue({ error: new Error('expired') })
    for (const q of ['?code=abc', '?token_hash=th&type=signup']) {
      const to = await get(`${q}&next=%2Fgroups`)
      expect(to.pathname).toBe('/sign-in')
      expect(to.searchParams.get('error')).toBe('link')
      expect(to.searchParams.get('next')).toBe('/groups')
    }
  })
})
