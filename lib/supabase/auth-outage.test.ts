// @vitest-environment node
// #58: with Auth down, an expired session gets its answer within the
// budget, not after auth-js's 30 s of retries, and keeps its cookies.
// The real @supabase/ssr clients and real fetch (undici), against a local
// HTTP fake of Auth: requests to the project's URL are sent to it.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { NextRequest, NextResponse } from 'next/server'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import targets from '../../supabase/targets.json'
import { AUTH_REFRESH_BUDGET_MS } from './auth-fetch'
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

const deletions = (res: NextResponse) =>
  res.headers
    .getSetCookie()
    .filter((c) => c.startsWith(NAME) && /(^[^=]+=;|Max-Age=0)/.test(c))

const request = (path: string) =>
  new NextRequest(`https://split.avi-koenig.dev${path}`, {
    headers: { cookie: expiredSessionCookie() },
  })

// How the fake answers: never (Auth container gone behind a proxy that
// holds the connection), or a 503 after Kong's ~2.5 s.
let mode:
  'hang' | 'slow503' | 'stalledBody' | 'refused' | 'badJson' | 'noContent' =
  'hang'
let hits = 0
let server: Server
let origin = ''
beforeAll(async () => {
  server = createServer((req, res) => {
    hits++
    if (mode === 'slow503')
      setTimeout(() => {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: 'name resolution failed' }))
      }, 2500)
    if (mode === 'noContent') {
      res.writeHead(204)
      res.end()
    }
    if (mode === 'badJson') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"access_token":') // complete, but not JSON
    }
    if (mode === 'stalledBody') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"access_token":') // headers flushed, the rest never comes
    }
    // 'hang': never answer.
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.closeAllConnections()
  return new Promise<void>((r) => server.close(() => r()))
})

beforeEach(() => {
  hits = 0
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
  const real = globalThis.fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    real(
      String(input instanceof Request ? input.url : input).replace(
        URL_,
        // 'refused': a port nothing listens on, so every attempt fails at once.
        mode === 'refused' ? 'http://127.0.0.1:9' : origin,
      ),
      init,
    ),
  )
})
afterEach(() => {
  server.closeAllConnections()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

// The budget, plus slack for the last attempt's start and CI.
const LIMIT_MS = AUTH_REFRESH_BUDGET_MS + 1500

describe.each([
  'hang',
  'slow503',
  'stalledBody',
  'refused',
  'badJson',
  'noContent',
] as const)('Auth %s', (m) => {
  it('route client: getClaims answers within the budget, cookies kept', async () => {
    mode = m
    const { supabase, apply } = createRouteClient(request('/auth/callback'))
    const t0 = performance.now()
    const { data, error } = await supabase.auth.getClaims()
    const took = performance.now() - t0
    expect(took).toBeLessThan(LIMIT_MS)
    expect(data).toBeNull()
    expect(error).not.toBeNull()
    if (m !== 'refused') expect(hits).toBeGreaterThanOrEqual(1)
    expect(deletions(apply(NextResponse.json({})))).toEqual([])
  }, 40_000)

  it('proxy: a protected page gets "try again" within the budget', async () => {
    mode = m
    const t0 = performance.now()
    const res = await updateSession(request('/groups'))
    const took = performance.now() - t0
    expect(took).toBeLessThan(LIMIT_MS)
    expect(res.status).toBe(503)
    expect(deletions(res)).toEqual([])
  }, 40_000)
})
