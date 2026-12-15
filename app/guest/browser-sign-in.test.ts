import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const signInAnonymously = vi.fn()
const createClient = vi.fn()
vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClient(...args),
}))

const { signInGuestInBrowser } = await import('./browser-sign-in')

beforeEach(() => {
  vi.stubEnv(
    'NEXT_PUBLIC_SUPABASE_URL',
    'https://abcdefghijklmnopqrst.supabase.co',
  )
  vi.stubEnv(
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    'sb_publishable_' + 'a'.repeat(31),
  )
  signInAnonymously.mockReset().mockResolvedValue({
    data: { session: { access_token: 'acc', refresh_token: 'ref' } },
    error: null,
  })
  createClient.mockReset().mockReturnValue({ auth: { signInAnonymously } })
})
afterEach(() => vi.unstubAllEnvs())

describe('signInGuestInBrowser', () => {
  it('signs in with the CAPTCHA token on a memory-only client', async () => {
    expect(await signInGuestInBrowser('tok')).toEqual({
      accessToken: 'acc',
      refreshToken: 'ref',
    })
    expect(signInAnonymously).toHaveBeenCalledWith({
      options: { captchaToken: 'tok' },
    })
    expect(createClient.mock.calls[0][2]).toEqual({
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    })
  })

  it.each([
    [{ code: 'captcha_failed', status: 400 }, 'captcha'],
    [{ code: 'over_request_rate_limit', status: 429 }, 'rate_limited'],
    [{ status: 429 }, 'rate_limited'],
    [{ code: 'anonymous_provider_disabled', status: 422 }, 'failed'],
  ])('Auth error %o → %s', async (error, expected) => {
    signInAnonymously.mockResolvedValue({ data: { session: null }, error })
    expect(await signInGuestInBrowser('tok')).toEqual({ error: expected })
  })

  it('a network failure is an error, not a throw', async () => {
    signInAnonymously.mockRejectedValue(new TypeError('fetch failed'))
    expect(await signInGuestInBrowser('tok')).toEqual({ error: 'failed' })
  })
})
