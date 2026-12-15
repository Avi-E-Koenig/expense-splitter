// @vitest-environment node
// The session cookie a production response sets carries Secure: the real
// route client and cookie queue, with Auth's answer stubbed (no network).
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import targets from '../../supabase/targets.json'
import { createRouteClient } from './server'

const PROD_URL = `https://${targets.production}.supabase.co`

function stubAuth() {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    // Only Auth's verify endpoint on the production project is answered.
    expect(String(input)).toMatch(new RegExp(`^${PROD_URL}/auth/v1/verify`))
    return Response.json({
      access_token: 'header.payload.signature',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: 'refresh',
      user: { id: 'u1', aud: 'authenticated', email: 'a@example.test' },
    })
  })
  vi.stubGlobal('fetch', fetch)
}

async function sessionSetCookies(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  stubAuth()
  const { supabase, apply } = createRouteClient(
    new NextRequest('https://split.avi-koenig.dev/auth/confirm'),
  )
  const { error } = await supabase.auth.verifyOtp({
    token_hash: 'a1'.repeat(28),
    type: 'signup',
  })
  expect(error).toBeNull()
  const res = apply(NextResponse.next())
  return res.headers
    .getSetCookie()
    .filter((c) => c.startsWith(`sb-${targets.production}-auth-token`))
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('session cookie attributes', () => {
  it('production: Secure, SameSite=Lax, Path=/, persistent', async () => {
    const cookies = await sessionSetCookies({
      VERCEL: '1',
      VERCEL_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    })
    expect(cookies.length).toBeGreaterThan(0)
    for (const c of cookies) {
      expect(c).toMatch(/; Secure/i)
      expect(c).toMatch(/; SameSite=lax/i)
      expect(c).toMatch(/; Path=\//)
      expect(c).toMatch(/; Max-Age=34560000/)
    }
  })
})
