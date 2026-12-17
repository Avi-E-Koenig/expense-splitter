// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sealEmailFlow } from '@/lib/auth/email-flow'
import { sealGoogleFlow } from '@/lib/auth/google-flow'

// The real route client and @supabase/ssr storage adapter, with Auth's
// HTTP mocked: a failed exchange emits no auth event, so the adapter never
// passes supabase-js's removal of the spent verifier on. The callback must
// expire it itself.
const { GET } = await import('./route')

const SUPABASE = 'http://127.0.0.1:54321'
const KEY = 'sb-127-auth-token'
const FLOW = '0123456789abcdef0123456789abcdef'
const SLOT = `${KEY}-flow-${FLOW}-code-verifier`
// What supabase-js stores (JSON) as @supabase/ssr encodes it.
const stored = (value: unknown) =>
  `base64-${Buffer.from(JSON.stringify(value)).toString('base64url')}`
const SLOT_VALUE = stored('the-flow-verifier')
// A throwaway test value, not a real secret.
const SECRET = 'test-auth-flow-secret-0123456789abcdef'

const tokenCalls: { url: string; body: Record<string, unknown> }[] = []
beforeEach(() => {
  tokenCalls.length = 0
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
  vi.stubEnv('AUTH_FLOW_SECRET', SECRET)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      tokenCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) })
      return new Response(
        JSON.stringify({
          code: 400,
          error_code: 'flow_state_not_found',
          msg: 'invalid flow state, no valid flow state found',
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )
    }),
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const call = (query: string, cookies: Record<string, string>) =>
  GET(
    new NextRequest(`http://localhost:3000/auth/callback${query}`, {
      headers: {
        cookie: Object.entries(cookies)
          .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
          .join('; '),
      },
    }),
  )
/** A cookie the response sets to a value, decoded as @supabase/ssr would. */
const written = (res: Response, name: string) => {
  const header = res.headers
    .getSetCookie()
    .find((h) => h.startsWith(`${name}=`) && !/Max-Age=0/.test(h))
  if (!header) return undefined
  const raw = decodeURIComponent(header.slice(name.length + 1).split(';')[0])
  return JSON.parse(
    Buffer.from(raw.slice('base64-'.length), 'base64url').toString(),
  )
}
const expired = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((h) => /; Path=\/(;|$)/.test(h) && /Max-Age=0/.test(h))
    .map((h) => h.slice(0, h.indexOf('=')))
    .sort()

it('Google: a failed exchange used this flow’s verifier, and expires it', async () => {
  const res = await call('?code=bad-code', {
    'es-google-flow': sealGoogleFlow(
      { mode: 'sign-in', next: '/', flow: FLOW },
      SLOT_VALUE,
      SECRET,
    ),
    [SLOT]: SLOT_VALUE,
    [`${KEY}-flows-code-verifier`]: stored([FLOW]),
    [`${KEY}-code-verifier`]: stored('the-flow-verifier'),
  })
  expect(tokenCalls).toHaveLength(1)
  expect(tokenCalls[0].url).toBe(`${SUPABASE}/auth/v1/token?grant_type=pkce`)
  expect(tokenCalls[0].body).toMatchObject({
    auth_code: 'bad-code',
    code_verifier: 'the-flow-verifier',
  })
  expect(new URL(res.headers.get('location')!).search).toBe('?google=failed')
  // This flow's slot, the fixed key while it mirrors it, and the index,
  // which listed only this flow.
  expect(expired(res)).toEqual(
    [SLOT, `${KEY}-code-verifier`, `${KEY}-flows-code-verifier`].sort(),
  )
  expect(res.headers.getSetCookie().some((h) => h.startsWith(`${KEY}=`))).toBe(
    false,
  )
})

it('Google: a refusal keeps an unrelated newer flow (another tab, a reset)', async () => {
  const OTHER = 'ffffffffffffffffffffffffffffffff'
  const otherSlot = `${KEY}-flow-${OTHER}-code-verifier`
  const res = await call('?error=access_denied&error_description=denied', {
    'es-google-flow': sealGoogleFlow(
      { mode: 'sign-in', next: '/', flow: FLOW },
      SLOT_VALUE,
      SECRET,
    ),
    [SLOT]: SLOT_VALUE,
    // The newer flow: its slot, the index, and the fixed key mirroring it.
    [otherSlot]: stored('newer-verifier'),
    [`${KEY}-flows-code-verifier`]: stored([FLOW, OTHER]),
    [`${KEY}-code-verifier`]: stored('newer-verifier'),
  })
  expect(tokenCalls).toHaveLength(0)
  expect(expired(res)).toEqual([SLOT])
  // The index loses only the spent id; the newer flow stays listed.
  expect(written(res, `${KEY}-flows-code-verifier`)).toEqual([OTHER])
  expect(written(res, otherSlot)).toBeUndefined()
})

it('Google: a refusal leaves an index that doesn’t list the flow alone', async () => {
  const OTHER = 'ffffffffffffffffffffffffffffffff'
  const res = await call('?error=access_denied', {
    'es-google-flow': sealGoogleFlow(
      { mode: 'sign-in', next: '/', flow: FLOW },
      SLOT_VALUE,
      SECRET,
    ),
    [SLOT]: SLOT_VALUE,
    [`${KEY}-flows-code-verifier`]: stored([OTHER]),
  })
  expect(expired(res)).toEqual([SLOT])
  expect(written(res, `${KEY}-flows-code-verifier`)).toBeUndefined()
})

// Round 2, item 2: the Google actions keep their verifier out of the fixed
// key, so a Google code reaching the generic path (its record gone) can't
// be exchanged there, without the guest checks.
it('a Google code without its record never spends the Google verifier', async () => {
  const res = await call('?code=google-code', {
    [SLOT]: SLOT_VALUE,
    [`${KEY}-flows-code-verifier`]: stored([FLOW]),
    'sb-127-auth-token': 'guest-session',
  })
  expect(tokenCalls).toHaveLength(0)
  expect(new URL(res.headers.get('location')!).pathname).toBe('/sign-in')
  expect(expired(res)).toEqual([])
  expect(res.headers.getSetCookie().some((h) => h.startsWith(`${KEY}=`))).toBe(
    false,
  )
})

// What an email action leaves (#133): the fixed verifier and its record.
const emailFlow = (verifier = stored('email-verifier')) => ({
  'es-email-flow': sealEmailFlow(
    { name: `${KEY}-code-verifier`, value: verifier },
    SECRET,
  ),
  [`${KEY}-code-verifier`]: verifier,
})

it('email PKCE: a failed exchange expires the verifier too', async () => {
  const res = await call('?code=bad-code', emailFlow())
  expect(tokenCalls[0].body).toMatchObject({ code_verifier: 'email-verifier' })
  expect(new URL(res.headers.get('location')!).pathname).toBe('/sign-in')
  expect(expired(res)).toEqual([`${KEY}-code-verifier`])
})

// #133: the fixed verifier is browser-writable. A Google verifier put
// there, then a Google code without its Google record, is never exchanged:
// neither with no email record nor with one sealed over another verifier.
it.each([
  ['no email record', {}],
  ['an email record for another verifier', { ...emailFlow() }],
])(
  'a Google verifier substituted into the fixed cookie, %s: never exchanged',
  async (_n, extra: Record<string, string>) => {
    const res = await call('?code=google-code', {
      ...extra,
      [SLOT]: SLOT_VALUE,
      [`${KEY}-flows-code-verifier`]: stored([FLOW]),
      [`${KEY}-code-verifier`]: SLOT_VALUE,
      'sb-127-auth-token': 'guest-session',
    })
    expect(tokenCalls).toHaveLength(0)
    expect(new URL(res.headers.get('location')!).pathname).toBe('/sign-in')
    // Only the substituted fixed key goes; the Google slot and the index
    // stay, and no session cookie is written.
    expect(expired(res)).toEqual([`${KEY}-code-verifier`])
    expect(
      res.headers.getSetCookie().some((h) => h.startsWith(`${KEY}=`)),
    ).toBe(false)
  },
)
