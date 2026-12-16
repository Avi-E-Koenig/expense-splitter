// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

const tokenCalls: { url: string; body: Record<string, unknown> }[] = []
beforeEach(() => {
  tokenCalls.length = 0
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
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
  expect(expired(res)).toEqual(
    [SLOT, `${KEY}-code-verifier`, `${KEY}-flows-code-verifier`].sort(),
  )
  expect(res.headers.getSetCookie().some((h) => h.startsWith(`${KEY}=`))).toBe(
    false,
  )
})

it('email PKCE: a failed exchange expires the verifier too', async () => {
  const res = await call('?code=bad-code', {
    [`${KEY}-code-verifier`]: stored('email-verifier'),
  })
  expect(tokenCalls[0].body).toMatchObject({ code_verifier: 'email-verifier' })
  expect(new URL(res.headers.get('location')!).pathname).toBe('/sign-in')
  expect(expired(res)).toEqual([`${KEY}-code-verifier`])
})
