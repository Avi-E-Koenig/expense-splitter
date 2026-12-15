// @vitest-environment node
// An expired session whose refresh Auth can't answer (429, 5xx) keeps its
// cookies; one Auth rejects (refresh_token_not_found) is cleared. The real
// @supabase/ssr clients and cookie queue, with Auth's answer stubbed.
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import targets from '../../supabase/targets.json'
import { updateSession } from './proxy'
import { createRouteClient } from './server'

const URL_ = `https://${targets.production}.supabase.co`
const NAME = `sb-${targets.production}-auth-token`

function expiredSessionCookie() {
  const b64 = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url')
  const past = Math.floor(Date.now() / 1000) - 600
  const session = {
    access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'u1', exp: past, session_id: 's1' })}.sig`,
    refresh_token: 'refresh-1',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: past,
    user: { id: 'u1', aud: 'authenticated', email: 'a@example.test' },
  }
  return `${NAME}=base64-${b64(session)}`
}

function stubRefresh(status: number, body: object) {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    expect(String(input)).toContain('/auth/v1/token?grant_type=refresh_token')
    // As GoTrue answers: the API version header makes auth-js read `code`.
    return Response.json(body, {
      status,
      headers: { 'x-supabase-api-version': '2024-01-01' },
    })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

// Set-Cookie headers that delete (empty value or Max-Age=0) the session.
const deletions = (res: NextResponse) =>
  res.headers
    .getSetCookie()
    .filter((c) => c.startsWith(NAME) && /(^[^=]+=;|Max-Age=0)/.test(c))

const request = (path: string) =>
  new NextRequest(`https://split.avi-koenig.dev${path}`, {
    headers: { cookie: expiredSessionCookie() },
  })

beforeEach(() => {
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const RATE_LIMITED = [
  429,
  { code: 'over_request_rate_limit', msg: 'slow down' },
] as const
// auth-js already treats 5xx as retryable (it retries, then keeps the
// session); 429 and 408 it treats as a final answer and signs out.
const TIMED_OUT = [408, { code: 'request_timeout', msg: 'timeout' }] as const
const REVOKED = [400, { code: 'refresh_token_not_found', msg: 'gone' }] as const

describe('a refresh Auth cannot answer keeps the session cookies', () => {
  it.each([
    ['429', RATE_LIMITED],
    ['408', TIMED_OUT],
  ])('route client, refresh %s: no deletion', async (_, [status, body]) => {
    const fetch = stubRefresh(status, body)
    const { supabase, apply } = createRouteClient(request('/auth/callback'))
    const { data, error } = await supabase.auth.getClaims()
    expect(data).toBeNull()
    expect(error?.status).toBe(status)
    expect(fetch).toHaveBeenCalled()
    expect(deletions(apply(NextResponse.next()))).toEqual([])
  })

  it('route client, refresh token revoked: the cookies are cleared', async () => {
    stubRefresh(...REVOKED)
    const { supabase, apply } = createRouteClient(request('/auth/callback'))
    await supabase.auth.getClaims()
    expect(deletions(apply(NextResponse.next())).length).toBeGreaterThan(0)
  })

  it('proxy, protected route, refresh 429: a 503 that keeps the session', async () => {
    stubRefresh(...RATE_LIMITED)
    const res = await updateSession(request('/groups'), ['/groups'])
    expect(res.status).toBe(503)
    expect(deletions(res)).toEqual([])
  })

  it('proxy, protected route, refresh revoked: sign-in, cookies cleared', async () => {
    stubRefresh(...REVOKED)
    const res = await updateSession(request('/groups'), ['/groups'])
    expect(res.status).toBe(307)
    expect(deletions(res).length).toBeGreaterThan(0)
  })
})
