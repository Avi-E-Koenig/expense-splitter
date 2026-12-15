// @vitest-environment node
// #57 on the guest path: an expired session whose refresh Auth can't
// answer (429) keeps its cookies and reads as "unavailable", not
// "nobody"; a revoked refresh token is cleared and reads as "nobody".
// The real @supabase/ssr clients, next/headers' cookie store faked, and
// Auth's answer stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import targets from '../../supabase/targets.json'

const NAME = `sb-${targets.production}-auth-token`
const jar = new Map<string, string>()
const writes: { name: string; value: string; options: { maxAge?: number } }[] =
  []
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: { maxAge?: number }) => {
      writes.push({ name, value, options })
    },
  }),
}))

const { createActionClient } = await import('@/lib/supabase/server')
const { currentSession, detachedClient, exchangeGuestSession } =
  await import('./handoff')

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
function expiredSession() {
  const past = Math.floor(Date.now() / 1000) - 600
  const session = {
    access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'u1', exp: past, session_id: 's1', is_anonymous: true })}.sig`,
    refresh_token: 'refresh-1',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: past,
    user: { id: 'u1', aud: 'authenticated', is_anonymous: true },
  }
  jar.set(NAME, `base64-${b64(session)}`)
}

function stubRefresh(status: number, body: object) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('/auth/v1/token?grant_type=refresh_token')
      // As GoTrue answers: the API version header makes auth-js read `code`.
      return Response.json(body, {
        status,
        headers: { 'x-supabase-api-version': '2024-01-01' },
      })
    }),
  )
}

const deleted = (
  list: { name: string; value: string; options: { maxAge?: number } }[],
) =>
  list.filter(
    (c) =>
      c.name.startsWith(NAME) && (c.value === '' || c.options.maxAge === 0),
  )

beforeEach(() => {
  jar.clear()
  writes.length = 0
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv(
    'NEXT_PUBLIC_SUPABASE_URL',
    `https://${targets.production}.supabase.co`,
  )
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('guest handoff, a refresh Auth cannot answer', () => {
  it('currentSession on the action client: 429 → unavailable, cookies kept', async () => {
    expiredSession()
    stubRefresh(429, { code: 'over_request_rate_limit', msg: 'slow down' })
    const now = await currentSession(await createActionClient())
    expect(now.kind).toBe('unavailable')
    expect(deleted(writes)).toEqual([])
  })

  it('currentSession on the action client: revoked → nobody, cookies cleared', async () => {
    expiredSession()
    stubRefresh(400, { code: 'refresh_token_not_found', msg: 'gone' })
    const now = await currentSession(await createActionClient())
    expect(now.kind).toBe('nobody')
    expect(deleted(writes).length).toBeGreaterThan(0)
  })

  it('detachedClient: a 429 exchange queues no session deletions', async () => {
    stubRefresh(429, { code: 'over_request_rate_limit', msg: 'slow down' })
    const { supabase, cookies } = detachedClient()
    const ok = await exchangeGuestSession(supabase, 'refresh-1', {
      sub: 'u1',
      sessionId: 's1',
    })
    expect(ok).toBe(false)
    expect(deleted(cookies())).toEqual([])
  })
})
