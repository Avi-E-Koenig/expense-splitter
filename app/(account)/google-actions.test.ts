// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GOOGLE_FLOW_COOKIE, openGoogleFlow } from '@/lib/auth/google-flow'

// D4: Google can't run in CI, so Auth is a mock. Real Google is Avi's one
// manual check on production.
const auth = {
  getUser: vi.fn(),
  signInWithOAuth: vi.fn(),
  linkIdentity: vi.fn(),
}
vi.mock('@/lib/supabase/server', () => ({
  createActionClient: async () => ({ auth }),
}))
let live = true
vi.mock('@/lib/features', async (original) => ({
  ...(await original<typeof import('@/lib/features')>()),
  get GOOGLE_SIGN_IN_LIVE() {
    return live
  },
}))
vi.mock('@/lib/auth/last-group', () => ({
  lastGroupPath: async () => '/groups/g1',
}))
type Set = { name: string; value: string; options: Record<string, unknown> }
const set: Set[] = []
// What the action's cookie store holds: supabase-js writes the flow's
// verifier through it (the mocks below do the same).
const jar = new Map<string, string>()
const jarCookies = () => [...jar].map(([name, value]) => ({ name, value }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: jarCookies,
    set: (name: string, value: string, options: Record<string, unknown>) =>
      set.push({ name, value, options }),
  }),
  headers: async () => new Headers({ host: 'localhost:3000' }),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`)
  },
}))

const { continueWithGoogle, saveGuestWithGoogle } =
  await import('./google-actions')

const SUPABASE = 'http://127.0.0.1:54321'
const AUTHORIZE = `${SUPABASE}/auth/v1/authorize?provider=google&code_challenge=c`
const GOOGLE = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x'
const GUEST = '5b0b6b9e-8f1c-4a57-9d3e-2f4a1c0e7b11'
const FLOW = '0123456789abcdef0123456789abcdef'
const writesVerifier = (url: string) => async () => {
  jar.set(`sb-127-auth-token-flow-${FLOW}-code-verifier`, 'base64-dmVy')
  return { data: { provider: 'google', url, flowId: FLOW }, error: null }
}

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [k, v] of Object.entries(fields)) data.set(k, v)
  return data
}
const flowCookie = () => {
  expect(set).toHaveLength(1)
  const [cookie] = set
  expect(cookie.name).toBe(GOOGLE_FLOW_COOKIE)
  expect(cookie.options).toMatchObject({
    httpOnly: true,
    sameSite: 'lax',
    path: '/auth/callback',
    maxAge: 600,
  })
  // Sealed under the verifier that was written: the callback can open it.
  return openGoogleFlow(cookie.value, jarCookies())
}

beforeEach(() => {
  live = true
  set.length = 0
  jar.clear()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
  for (const fn of Object.values(auth)) fn.mockReset()
  auth.signInWithOAuth.mockImplementation(writesVerifier(AUTHORIZE))
  auth.getUser.mockResolvedValue({
    data: { user: { id: GUEST, is_anonymous: true } },
    error: null,
  })
  auth.linkIdentity.mockImplementation(writesVerifier(GOOGLE))
})
afterEach(() => vi.unstubAllEnvs())

describe('with the flag off', () => {
  it('neither action calls Auth or sets a cookie', async () => {
    live = false
    expect(await continueWithGoogle({}, form({ next: '/' }))).toEqual({
      message: expect.stringMatching(/isn’t available/),
    })
    expect(await saveGuestWithGoogle({}, form({ user: GUEST }))).toEqual({
      message: expect.stringMatching(/isn’t available/),
    })
    for (const fn of Object.values(auth)) expect(fn).not.toHaveBeenCalled()
    expect(set).toEqual([])
  })
})

describe('continueWithGoogle', () => {
  it('starts a PKCE sign-in back to the callback and leaves for Auth', async () => {
    await expect(
      continueWithGoogle({}, form({ next: '/groups/x?tab=1' })),
    ).rejects.toThrow(`REDIRECT ${AUTHORIZE}`)
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: {
        redirectTo: 'http://localhost:3000/auth/callback',
        skipBrowserRedirect: true,
      },
    })
    expect(flowCookie()).toEqual({
      mode: 'sign-in',
      next: '/groups/x?tab=1',
      flow: FLOW,
    })
  })

  it('keeps an unsafe next out of the cookie', async () => {
    await expect(
      continueWithGoogle({}, form({ next: '/a/..//evil.example' })),
    ).rejects.toThrow('REDIRECT')
    expect(flowCookie()).toEqual({ mode: 'sign-in', next: '/', flow: FLOW })
  })

  it.each([
    ['an Auth error', { data: { url: null }, error: { code: 'x' } }],
    [
      'a URL off our project',
      { data: { url: 'https://evil.example/' }, error: null },
    ],
  ])('on %s, stays with a message and no cookie', async (_name, result) => {
    auth.signInWithOAuth.mockResolvedValue(result)
    expect(await continueWithGoogle({}, form({}))).toEqual({
      message: expect.stringMatching(/went wrong/),
    })
    expect(set).toEqual([])
  })

  it.each([
    [
      'no verifier was written',
      async () => ({ data: { url: AUTHORIZE, flowId: FLOW }, error: null }),
    ],
    [
      'no flow id came back',
      async () => {
        jar.set(`sb-127-auth-token-flow-${FLOW}-code-verifier`, 'v')
        return { data: { url: AUTHORIZE, flowId: null }, error: null }
      },
    ],
  ])(
    'when %s, nothing can be sealed: no cookie, no leaving',
    async (_n, impl) => {
      auth.signInWithOAuth.mockImplementation(impl)
      expect(await continueWithGoogle({}, form({}))).toEqual({
        message: expect.stringMatching(/went wrong/),
      })
      expect(set).toEqual([])
    },
  )

  it('a throwing client is the same message', async () => {
    auth.signInWithOAuth.mockRejectedValue(new Error('network'))
    expect(await continueWithGoogle({}, form({}))).toEqual({
      message: expect.stringMatching(/went wrong/),
    })
  })
})

describe('saveGuestWithGoogle', () => {
  it('links Google to the same guest and records the guest for the callback', async () => {
    await expect(
      saveGuestWithGoogle({}, form({ user: GUEST })),
    ).rejects.toThrow(`REDIRECT ${GOOGLE}`)
    expect(auth.linkIdentity).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: 'http://localhost:3000/auth/callback' },
    })
    expect(flowCookie()).toEqual({
      mode: 'link',
      guest: GUEST,
      next: '/groups/g1',
      flow: FLOW,
    })
  })

  it('asks Auth who is signed in (getUser), not the cookie', async () => {
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: 'AuthSessionMissingError' },
    })
    expect(await saveGuestWithGoogle({}, form({ user: GUEST }))).toEqual({
      message: expect.stringMatching(/went wrong/),
    })
    expect(auth.linkIdentity).not.toHaveBeenCalled()
  })

  it('refuses an account: only a guest links', async () => {
    auth.getUser.mockResolvedValue({
      data: { user: { id: GUEST, is_anonymous: false } },
      error: null,
    })
    expect(await saveGuestWithGoogle({}, form({ user: GUEST }))).toMatchObject({
      ended: true,
      message: expect.stringMatching(/already signed in to an account/),
    })
    expect(auth.linkIdentity).not.toHaveBeenCalled()
    expect(set).toEqual([])
  })

  it('refuses when another guest is signed in than the page showed', async () => {
    expect(
      await saveGuestWithGoogle({}, form({ user: 'someone-else' })),
    ).toMatchObject({ ended: true, message: expect.stringMatching(/changed/) })
    expect(auth.linkIdentity).not.toHaveBeenCalled()
  })

  it.each([
    [
      'an Auth error (provider off, manual linking off)',
      { data: { url: null }, error: { code: 'validation_failed' } },
    ],
    [
      'a URL that isn’t Google',
      { data: { url: 'https://evil.example/' }, error: null },
    ],
    [
      'a plain-http Google URL',
      { data: { url: 'http://accounts.google.com/' }, error: null },
    ],
  ])(
    'on %s, stays a guest with a message and no cookie',
    async (_n, result) => {
      auth.linkIdentity.mockResolvedValue(result)
      expect(await saveGuestWithGoogle({}, form({ user: GUEST }))).toEqual({
        message: expect.stringMatching(/went wrong/),
      })
      expect(set).toEqual([])
    },
  )
})
