// check-keys.mjs with every provider mocked: destinations are validated
// before a credential leaves, redirects are refused, dependent checks skip,
// and no output line ever contains a secret.
import { describe, expect, it, vi } from 'vitest'
import { CURRENCY_BASE, runChecks } from './check-keys.mjs'

const targets = {
  production: 'prodref000000000000a',
  staging: 'stagingref0000000000',
}

// Distinctive fake secrets: any of them in the output is a leak.
const SECRETS = {
  TURNSTILE_SECRET_KEY: '0x4FAKE-turnstile-secret-111',
  GOOGLE_OAUTH_CLIENT_SECRET: 'FAKE-google-secret-222',
  SMTP_PASSWORD: 'FAKE-smtp-password-333',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_FAKE444',
  SUPABASE_SECRET_KEY: 'sb_secret_FAKE555',
  STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_FAKE666',
  CURRENCY_API_KEY: 'FAKEcurrency777',
  SUPABASE_DB_PASSWORD: 'FAKE-db-password-888',
  STAGING_SUPABASE_DB_PASSWORD: 'FAKE-staging-db-999',
  VERCEL_TOKEN: 'FAKE-vercel-token-000',
}
const baseEnv = () => ({
  ...SECRETS,
  GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com',
  SMTP_HOST: 'smtp.forwardemail.net',
  SMTP_PORT: '465',
  SMTP_USER: 'noreply@avi-koenig.dev',
  NEXT_PUBLIC_SUPABASE_URL: `https://${targets.production}.supabase.co`,
  STAGING_NEXT_PUBLIC_SUPABASE_URL: `https://${targets.staging}.supabase.co`,
  SUPABASE_DB_POOLER_HOST: 'aws-0-eu-west-1.pooler.supabase.com',
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

// Answers like the real providers do for a healthy credential set.
function healthyFetch(url: string) {
  if (url.includes('turnstile'))
    return json({ success: false, 'error-codes': ['invalid-input-response'] })
  if (url.includes('oauth2.googleapis.com'))
    return json({ error: 'invalid_grant' }, 400)
  if (url.startsWith(CURRENCY_BASE)) return json({ result: 'success' })
  return json({})
}

async function check(
  env: Record<string, string> = baseEnv(),
  fetchImpl: (
    url: string,
    init: RequestInit,
  ) => Response | Promise<Response> = healthyFetch,
  { smtpLogin = vi.fn(async () => {}), dbLogin = vi.fn(async () => {}) } = {},
) {
  const lines: string[] = []
  const fetch = vi.fn(async (url: string, init: RequestInit) =>
    fetchImpl(url, init),
  )
  const failed = await runChecks({
    env,
    targets,
    fetch,
    smtpLogin,
    dbLogin,
    log: (l: string) => lines.push(l),
  })
  const out = lines.join('\n')
  for (const secret of Object.values(SECRETS)) expect(out).not.toContain(secret)
  return { failed, out, fetch, smtpLogin, dbLogin }
}

const sentTo = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.map(([url]) => new URL(url as string).host)

describe('check-keys', () => {
  it('passes a healthy credential set and refuses redirects on every request', async () => {
    const { failed, out, fetch } = await check()
    expect(failed).toBe(0)
    expect(out).toContain('All credentials verified.')
    for (const [, init] of fetch.mock.calls)
      expect((init as RequestInit).redirect).toBe('error')
  })

  it('sends no Supabase key to a wrong production URL, and skips the secret-key check', async () => {
    const env = {
      ...baseEnv(),
      NEXT_PUBLIC_SUPABASE_URL: 'https://evil.example',
    }
    const { failed, out, fetch } = await check(env)
    expect(out).toMatch(
      /FAIL {2}Supabase publishable key.*not the production API URL/,
    )
    expect(out).toMatch(/SKIP {2}Supabase secret key/)
    expect(sentTo(fetch)).not.toContain('evil.example')
    expect(sentTo(fetch)).not.toContain(`${targets.production}.supabase.co`)
    expect(failed).toBe(2)
  })

  it('refuses a wrong SMTP host or pooler host before sending', async () => {
    const env = {
      ...baseEnv(),
      SMTP_HOST: 'smtp.evil.example',
      SUPABASE_DB_POOLER_HOST: 'db.evil.example',
    }
    const { out, fetch, smtpLogin, dbLogin } = await check(env)
    expect(smtpLogin).not.toHaveBeenCalled()
    expect(dbLogin).not.toHaveBeenCalled()
    expect(sentTo(fetch)).not.toContain('evil.example')
    expect(out).toMatch(
      /FAIL {2}SMTP login.*SMTP_HOST is not smtp\.forwardemail\.net/,
    )
    expect(out).toMatch(/SKIP {2}Production DB/)
    expect(out).toMatch(/SKIP {2}Staging DB/)
  })

  it('ignores a CURRENCY_API_BASE_URL in the env file: the origin is code', async () => {
    const env = {
      ...baseEnv(),
      CURRENCY_API_BASE_URL: 'https://evil.example/v6',
    }
    const { failed, fetch } = await check(env)
    expect(failed).toBe(0)
    expect(sentTo(fetch)).not.toContain('evil.example')
    expect(sentTo(fetch)).toContain(new URL(CURRENCY_BASE).host)
  })

  it('reports a rejected redirect without the error text', async () => {
    const { out } = await check(baseEnv(), (url) => {
      if (url.includes('vercel'))
        throw new TypeError(`redirect refused for ${SECRETS.VERCEL_TOKEN}`)
      return healthyFetch(url)
    })
    expect(out).toContain(
      'FAIL  Vercel token (VERCEL_TOKEN): request failed (network error, timeout or redirect)',
    )
  })

  it('reports a malformed response by status only', async () => {
    const { out } = await check(baseEnv(), (url) =>
      url.includes('turnstile')
        ? new Response(`<html>${SECRETS.TURNSTILE_SECRET_KEY}</html>`, {
            status: 502,
          })
        : healthyFetch(url),
    )
    expect(out).toContain(
      'FAIL  Turnstile secret (TURNSTILE_SECRET_KEY): malformed response (HTTP 502)',
    )
  })

  it('names a missing credential and never calls its provider', async () => {
    const env: Record<string, string> = baseEnv()
    delete env.GOOGLE_OAUTH_CLIENT_SECRET
    const { out, fetch } = await check(env)
    expect(out).toContain(
      'FAIL  Google OAuth client (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET): missing GOOGLE_OAUTH_CLIENT_SECRET',
    )
    expect(sentTo(fetch)).not.toContain('oauth2.googleapis.com')
  })

  it('prints only allowlisted provider codes', async () => {
    const { out } = await check(baseEnv(), (url) =>
      url.includes('oauth2')
        ? json({ error: SECRETS.GOOGLE_OAUTH_CLIENT_SECRET }, 400)
        : healthyFetch(url),
    )
    expect(out).toContain('expected invalid_grant, got other')
  })

  it('hides the text of unexpected errors', async () => {
    const smtpLogin = vi.fn(async () => {
      throw new Error(`auth failed for ${SECRETS.SMTP_PASSWORD}`)
    })
    const { out } = await check(baseEnv(), healthyFetch, { smtpLogin })
    expect(out).toContain('unexpected error (details hidden)')
  })
})
