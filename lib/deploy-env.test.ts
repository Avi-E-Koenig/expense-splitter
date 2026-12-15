import { describe, expect, it, vi } from 'vitest'

// Fixed refs, so the tests don't depend on supabase/targets.json.
vi.mock('../supabase/targets.json', () => ({
  default: {
    production: 'prodprodprodprodprod',
    staging: 'stagstagstagstagstag',
  },
}))

const {
  canUsePrivileged,
  credentialNames,
  deployEnvProblems,
  health,
  supabasePublicConfig,
  supabaseRefOf,
  vercelEnvOf,
} = await import('./deploy-env')

const PROD_URL = 'https://prodprodprodprodprod.supabase.co'
const STAGING_URL = 'https://stagstagstagstagstag.supabase.co'
const KEY = 'sb_publishable_x'

describe('supabaseRefOf', () => {
  it('reads the ref of a hosted project, "local" for a local stack', () => {
    expect(supabaseRefOf({ NEXT_PUBLIC_SUPABASE_URL: PROD_URL })).toBe(
      'prodprodprodprodprod',
    )
    expect(
      supabaseRefOf({ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }),
    ).toBe('local')
  })

  it('is null for a missing, malformed or foreign URL', () => {
    expect(supabaseRefOf({})).toBeNull()
    expect(supabaseRefOf({ NEXT_PUBLIC_SUPABASE_URL: 'nope' })).toBeNull()
    expect(
      supabaseRefOf({ NEXT_PUBLIC_SUPABASE_URL: 'https://example.com' }),
    ).toBeNull()
  })

  it.each([
    'http://prodprodprodprodprod.supabase.co',
    'https://user:pw@prodprodprodprodprod.supabase.co',
    'https://prodprodprodprodprod.supabase.co:8443',
    'https://prodprodprodprodprod.supabase.co/rest/v1',
    'https://prodprodprodprodprod.supabase.co/?x=1',
    'https://prodprodprodprodprod.supabase.co/#x',
    'https://prodprodprodprodprod.supabase.co?',
    'ftp://127.0.0.1',
  ])('rejects %s: a hosted URL is a bare https origin', (url) => {
    expect(supabaseRefOf({ NEXT_PUBLIC_SUPABASE_URL: url })).toBeNull()
  })

  it('accepts a trailing slash', () => {
    expect(supabaseRefOf({ NEXT_PUBLIC_SUPABASE_URL: `${PROD_URL}/` })).toBe(
      'prodprodprodprodprod',
    )
  })
})

describe('credentialNames', () => {
  it.each([
    'SUPABASE_SECRET_KEY',
    'SUPABASE_DB_PASSWORD',
    'CRON_SECRET',
    'CURRENCY_API_KEY',
    'TURNSTILE_SECRET_KEY',
    'VERCEL_AUTOMATION_BYPASS_SECRET',
    'SOME_FUTURE_SECRET',
    'POSTGRES_URL',
  ])('names %s', (name) => {
    expect(credentialNames({ [name]: 'x' })).toEqual([name])
  })

  it('ignores public, empty and unrelated variables', () => {
    expect(
      credentialNames({
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'x',
        SUPABASE_SECRET_KEY: '',
        VERCEL_GIT_COMMIT_SHA: 'abc',
        VERCEL_OIDC_TOKEN: 'x',
      }),
    ).toEqual([])
  })
})

describe('vercelEnvOf', () => {
  it('is local only when nothing says Vercel', () => {
    expect(vercelEnvOf({})).toBe('local')
    expect(vercelEnvOf({ VERCEL_ENV: 'preview' })).toBe('preview')
  })

  it.each([
    { VERCEL: '1' },
    { VERCEL: '1', VERCEL_ENV: 'staging' },
    { VERCEL_ENV: 'Production' },
  ])('is unknown, never local, for %o', (env) => {
    expect(vercelEnvOf(env)).toBe('unknown')
  })
})

describe('canUsePrivileged', () => {
  it('allows Vercel production with its own project, and a local stack', () => {
    expect(
      canUsePrivileged({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toBe(true)
    expect(
      canUsePrivileged({ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }),
    ).toBe(true)
  })

  it('fails closed everywhere else', () => {
    expect(
      canUsePrivileged({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      }),
    ).toBe(false)
    expect(canUsePrivileged({ NEXT_PUBLIC_SUPABASE_URL: STAGING_URL })).toBe(
      false,
    )
    expect(canUsePrivileged({})).toBe(false)
  })

  it('refuses production until its project config validates', () => {
    expect(canUsePrivileged({ VERCEL_ENV: 'production' })).toBe(false)
    expect(
      canUsePrivileged({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toBe(false)
  })

  it('refuses an unknown Vercel environment, even with a local stack', () => {
    expect(
      canUsePrivileged({
        VERCEL: '1',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      }),
    ).toBe(false)
  })
})

describe('supabasePublicConfig', () => {
  it('returns the configured pair for the matching environment', () => {
    expect(
      supabasePublicConfig({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toEqual({ url: STAGING_URL, key: KEY })
  })

  it('throws instead of falling back when values are missing', () => {
    expect(() => supabasePublicConfig({ VERCEL_ENV: 'preview' })).toThrow(
      /missing/,
    )
  })

  it('never lets a preview or local build use production', () => {
    for (const VERCEL_ENV of ['preview', undefined]) {
      expect(() =>
        supabasePublicConfig({
          VERCEL_ENV,
          NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        }),
      ).toThrow(/production/)
    }
  })

  it('requires production to use production and previews staging', () => {
    expect(() =>
      supabasePublicConfig({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toThrow(/production/)
    expect(() =>
      supabasePublicConfig({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toThrow(/staging/)
  })
})

describe('deployEnvProblems', () => {
  it('passes a clean preview', () => {
    expect(
      deployEnvProblems({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toEqual([])
  })

  it('fails a preview that holds a credential, naming it', () => {
    expect(
      deployEnvProblems({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        VERCEL_AUTOMATION_BYPASS_SECRET: 'value-that-must-not-leak',
      }),
    ).toEqual(['Credentials in a preview: VERCEL_AUTOMATION_BYPASS_SECRET'])
  })

  it('allows server credentials in production', () => {
    expect(
      deployEnvProblems({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        SUPABASE_SECRET_KEY: 'x',
      }),
    ).toEqual([])
  })

  it('does not apply outside Vercel', () => {
    expect(deployEnvProblems({})).toEqual([])
  })

  it('fails on Vercel when VERCEL_ENV is missing or unknown', () => {
    expect(deployEnvProblems({ VERCEL: '1' })).toEqual([
      'Unknown Vercel environment',
    ])
    expect(deployEnvProblems({ VERCEL: '1', VERCEL_ENV: 'qa' })).toEqual([
      'Unknown Vercel environment',
    ])
  })
})

describe('health', () => {
  it('reports availability only in production', () => {
    expect(
      health({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
        SUPABASE_SECRET_KEY: 'x',
      }),
    ).toEqual({ ok: true })
  })

  it('adds diagnostics elsewhere, never a value', () => {
    const result = health({
      VERCEL_ENV: 'preview',
      NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
      CRON_SECRET: 'value-that-must-not-leak',
    })
    expect(result).toEqual({
      ok: true,
      vercelEnv: 'preview',
      supabaseRef: 'stagstagstagstagstag',
      privileged: true,
    })
    expect(JSON.stringify(result)).not.toContain('value-that-must-not-leak')
  })
})
