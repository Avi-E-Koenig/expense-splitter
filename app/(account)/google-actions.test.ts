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
    set: (name: string, value: string, options: Record<string, unknown>) => {
      set.push({ name, value, options })
      if (options.maxAge === 0) jar.delete(name)
      else jar.set(name, value)
    },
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
const SLOT = `sb-127-auth-token-flow-${FLOW}-code-verifier`
const LEGACY = 'sb-127-auth-token-code-verifier'
// A throwaway test value, not a real secret.
const SECRET = 'test-auth-flow-secret-0123456789abcdef'
const INDEX = 'sb-127-auth-token-flows-code-verifier'
const slotOf = (flow: string) => `sb-127-auth-token-flow-${flow}-code-verifier`
const stored = (value: unknown) =>
  `base64-${Buffer.from(JSON.stringify(value)).toString('base64url')}`
const indexOf = (): string[] =>
  jar.has(INDEX)
    ? JSON.parse(Buffer.from(jar.get(INDEX)!.slice(7), 'base64url').toString())
    : []
/**
 * As supabase-js's storePKCEVerifier does: the flow's slot, its id at the
 * end of the pending-flow index (at most 5: the oldest flow's slot is
 * evicted), and the fixed key mirroring it.
 */
const startFlow = (flow: string) => {
  jar.set(slotOf(flow), 'base64-Z29vZ2xl')
  const index = [...indexOf().filter((id) => id !== flow), flow]
  while (index.length > 5) jar.delete(slotOf(index.shift()!))
  jar.set(INDEX, stored(index))
  jar.set(LEGACY, 'base64-Z29vZ2xl')
}
const writesVerifier = (url: string) => async () => {
  startFlow(FLOW)
  return { data: { provider: 'google', url, flowId: FLOW }, error: null }
}

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [k, v] of Object.entries(fields)) data.set(k, v)
  return data
}
const flowCookie = () => {
  const records = set.filter((c) => c.name === GOOGLE_FLOW_COOKIE)
  expect(records).toHaveLength(1)
  const [cookie] = records
  expect(cookie.name).toBe(GOOGLE_FLOW_COOKIE)
  expect(cookie.options).toMatchObject({
    httpOnly: true,
    sameSite: 'lax',
    path: '/auth/callback',
    maxAge: 600,
  })
  // Signed under the server secret, over the verifier that was written:
  // the callback can open it.
  return openGoogleFlow(cookie.value, jarCookies(), SECRET)
}

beforeEach(() => {
  live = true
  set.length = 0
  jar.clear()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
  vi.stubEnv('AUTH_FLOW_SECRET', SECRET)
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

// Google is available only with the flag, the secret and the right
// environment (googleSignInAvailable): anything else starts nothing.
describe('where Google is unavailable', () => {
  it.each([
    ['no AUTH_FLOW_SECRET', { AUTH_FLOW_SECRET: '' }],
    ['a secret under 32 bytes', { AUTH_FLOW_SECRET: 'short-secret' }],
    ['a preview, flag on', { VERCEL: '1', VERCEL_ENV: 'preview' }],
    ['Vercel development', { VERCEL: '1', VERCEL_ENV: 'development' }],
  ])('%s: neither action calls Auth or sets a cookie', async (_n, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    expect(await continueWithGoogle({}, form({}))).toEqual({
      message: expect.stringMatching(/isn’t available/),
    })
    expect(await saveGuestWithGoogle({}, form({ user: GUEST }))).toEqual({
      message: expect.stringMatching(/isn’t available/),
    })
    for (const fn of Object.values(auth)) expect(fn).not.toHaveBeenCalled()
    expect(set).toEqual([])
  })
})

// The callback's generic ?code= path exchanges with the fixed verifier and
// runs no guest checks: a Google verifier must never be left there.
describe('the fixed verifier key', () => {
  it.each([
    ['continueWithGoogle', () => continueWithGoogle({}, form({}))],
    [
      'saveGuestWithGoogle',
      () => saveGuestWithGoogle({}, form({ user: GUEST })),
    ],
  ])(
    '%s restores what it held before (an email flow’s verifier)',
    async (_n, run) => {
      jar.set(LEGACY, 'base64-ZW1haWw')
      await expect(run()).rejects.toThrow('REDIRECT')
      expect(jar.get(LEGACY)).toBe('base64-ZW1haWw')
      expect(jar.get(SLOT)).toBe('base64-Z29vZ2xl')
      expect(set.find((c) => c.name === LEGACY)?.options).toMatchObject({
        path: '/',
        sameSite: 'lax',
      })
    },
  )

  it.each([
    ['continueWithGoogle', () => continueWithGoogle({}, form({}))],
    [
      'saveGuestWithGoogle',
      () => saveGuestWithGoogle({}, form({ user: GUEST })),
    ],
  ])('%s removes it when it held nothing before', async (_n, run) => {
    await expect(run()).rejects.toThrow('REDIRECT')
    expect(jar.has(LEGACY)).toBe(false)
    expect(set.find((c) => c.name === LEGACY)?.options).toMatchObject({
      path: '/',
      maxAge: 0,
    })
  })

  // supabase-js writes the verifier before asking Auth for the start URL
  // (GoTrueClient linkIdentity / signInWithOAuth), then can still fail.
  const failsAfterWrite = (result: unknown) => async () => {
    await writesVerifier(GOOGLE)()
    if (result instanceof Error) throw result
    return result
  }
  it.each([
    ['an Auth error', { data: { url: null }, error: new Error('500') }],
    ['a throw', new Error('network')],
    [
      'an unknown start URL',
      { data: { url: 'https://evil.example', flowId: FLOW }, error: null },
    ],
    ['no flow id', { data: { url: GOOGLE }, error: null }],
  ])(
    'a failed start after the verifier write (%s) restores it too',
    async (_n, result) => {
      for (const [action, run] of [
        [auth.signInWithOAuth, () => continueWithGoogle({}, form({}))],
        [
          auth.linkIdentity,
          () => saveGuestWithGoogle({}, form({ user: GUEST })),
        ],
      ] as const) {
        jar.clear()
        set.length = 0
        jar.set(LEGACY, 'base64-ZW1haWw')
        action.mockImplementationOnce(failsAfterWrite(result))
        expect(await run()).toEqual({
          message: expect.stringMatching(/went wrong/),
        })
        expect(jar.get(LEGACY)).toBe('base64-ZW1haWw')
        expect(set.some((c) => c.name === GOOGLE_FLOW_COOKIE)).toBe(false)

        jar.clear()
        set.length = 0
        action.mockImplementationOnce(failsAfterWrite(result))
        await run()
        expect(jar.has(LEGACY)).toBe(false)
        // Nothing of the failed start is left: no slot, no index.
        expect([...jar.keys()]).toEqual([])
      }
    },
  )

  // Review round 4: the index holds at most 5 flows, so a failed start
  // left behind could evict a real pending flow.
  const PENDING = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(32))
  it.each([
    ['an Auth error', { data: { url: null }, error: new Error('500') }],
    ['a throw', new Error('network')],
  ])(
    'a failed start (%s) rolls back its slot and index entry; pending flows survive',
    async (_n, result) => {
      for (const [action, run] of [
        [auth.signInWithOAuth, () => continueWithGoogle({}, form({}))],
        [
          auth.linkIdentity,
          () => saveGuestWithGoogle({}, form({ user: GUEST })),
        ],
      ] as const) {
        jar.clear()
        set.length = 0
        for (const flow of PENDING) startFlow(flow)
        jar.set(LEGACY, 'base64-ZW1haWw')
        const before = new Map(jar)
        action.mockImplementationOnce(failsAfterWrite(result))
        expect(await run()).toEqual({
          message: expect.stringMatching(/went wrong/),
        })
        expect(jar.has(SLOT)).toBe(false)
        expect(indexOf()).toEqual(PENDING)
        // The oldest flow, evicted by the failed start, is back.
        expect(new Map(jar)).toEqual(before)
      }
    },
  )

  it('a start that leaves keeps its slot and index entry', async () => {
    for (const flow of PENDING.slice(0, 2)) startFlow(flow)
    await expect(continueWithGoogle({}, form({}))).rejects.toThrow('REDIRECT')
    expect(jar.has(SLOT)).toBe(true)
    expect(indexOf()).toEqual([...PENDING.slice(0, 2), FLOW])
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
        jar.set(SLOT, 'v')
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
      // No flow record; what the failed start wrote is only rolled back.
      expect(set.some((c) => c.name === GOOGLE_FLOW_COOKIE)).toBe(false)
      expect(set.every((c) => c.options.maxAge === 0)).toBe(true)
      expect(jar.size).toBe(0)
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
