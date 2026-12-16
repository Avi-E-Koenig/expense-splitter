import { describe, expect, it, vi } from 'vitest'

// Fixed refs, so the tests don't depend on supabase/targets.json.
vi.mock('../supabase/targets.json', () => ({
  default: {
    production: 'prodprodprodprodprod',
    staging: 'stagstagstagstagstag',
  },
}))

const {
  browserSupabaseConfig,
  canUsePrivileged,
  credentialNames,
  supabaseAdminConfig,
  hasAdminConfig,
  authFlowSecretOf,
  deployEnvProblems,
  googleSignInAvailable,
  health,
  publicCredentialNames,
  supabasePublicConfig,
  supabaseRefOf,
  vercelEnvOf,
} = await import('./deploy-env')

const PROD_URL = 'https://prodprodprodprodprod.supabase.co'
const STAGING_URL = 'https://stagstagstagstagstag.supabase.co'
const KEY = 'sb_publishable_x'
const SITE_KEY = '0x4AAAAAAAexample'

// Google sign-in is on (lib/features.ts), so a production build needs
// the flow secret (#18 part B).
const FLOW_SECRET = { AUTH_FLOW_SECRET: 'f'.repeat(32) }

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

  it.each(['FOO_API_KEY', 'STRIPE_API_KEY', 'GITHUB_TOKEN', 'SOME_TOKEN_V2'])(
    'names an unlisted server-side API key or token: %s (#38)',
    (name) => {
      expect(credentialNames({ [name]: 'x' })).toEqual([name])
    },
  )

  it('allows only the listed Vercel system tokens, not any VERCEL_ name (#38)', () => {
    expect(credentialNames({ VERCEL_OIDC_TOKEN: 'x' })).toEqual([])
    expect(credentialNames({ VERCEL_ARTIFACTS_TOKEN: 'x' })).toEqual([])
    expect(credentialNames({ VERCEL_SOME_NEW_TOKEN: 'x' })).toEqual([
      'VERCEL_SOME_NEW_TOKEN',
    ])
  })

  // release.yml builds and starts the staging candidate as a preview on an
  // Actions runner, so the runner's own variables meet this check there.
  // CI's unit job runs on the same kind of runner with no env of its own:
  // if GitHub injects a token-named variable, this names it here first.
  it.runIf(process.env.GITHUB_ACTIONS === 'true')(
    "an Actions runner's own environment holds no credential-looking name (#38)",
    () => {
      expect(credentialNames(process.env)).toEqual([])
    },
  )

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

describe('publicCredentialNames', () => {
  // Fake values shaped like real credentials; none is a real key.
  const FAKE_SECRET = 'sb_secret_fake0000000000000000000'
  const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.fake'

  it.each([
    [
      'a Supabase secret key',
      { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: FAKE_SECRET },
    ],
    ['a JWT', { NEXT_PUBLIC_ANYTHING: FAKE_JWT }],
    ['a padded secret', { NEXT_PUBLIC_ANYTHING: ` ${FAKE_SECRET}` }],
    ['a secret-like name', { NEXT_PUBLIC_SUPABASE_SECRET_KEY: 'x' }],
    ['a known credential name', { NEXT_PUBLIC_CURRENCY_API_KEY: 'x' }],
    ['the Vercel token', { NEXT_PUBLIC_VERCEL_TOKEN: 'x' }],
    ['any API key', { NEXT_PUBLIC_MAPS_API_KEY: 'x' }],
    ['any token', { NEXT_PUBLIC_GITHUB_TOKEN: 'x' }],
  ])('names a NEXT_PUBLIC_* holding %s', (_, env) => {
    expect(publicCredentialNames(env)).toEqual(Object.keys(env))
  })

  it('leaves the real public keys alone', () => {
    expect(
      publicCredentialNames({
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: '0x4AAAAAAAfakefakefake',
        SUPABASE_SECRET_KEY: FAKE_SECRET,
      }),
    ).toEqual([])
  })

  it('fails every build that inlines one, local included, never echoing it', () => {
    for (const VERCEL_ENV of ['production', 'preview', undefined]) {
      const problems = deployEnvProblems({
        VERCEL_ENV,
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: FAKE_SECRET,
      })
      expect(problems[0]).toBe(
        'Credentials in public variables: NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      )
      expect(problems.join('\n')).not.toContain(FAKE_SECRET)
    }
  })

  it('makes supabasePublicConfig throw without the value', () => {
    let message = ''
    try {
      supabasePublicConfig({
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: FAKE_SECRET,
      })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/)
    expect(message).not.toContain(FAKE_SECRET)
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

describe('hasAdminConfig', () => {
  it('is supabaseAdminConfig as a boolean, for pages that only ask', () => {
    const local = { NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }
    expect(
      hasAdminConfig({ ...local, SUPABASE_SECRET_KEY: 'sb_secret_x' }),
    ).toBe(true)
    expect(hasAdminConfig(local)).toBe(false)
    expect(
      hasAdminConfig({
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        SUPABASE_SECRET_KEY: 'sb_secret_x',
      }),
    ).toBe(false)
  })
})

describe('supabaseAdminConfig', () => {
  const SECRET = 'sb_secret_x'
  const local = { NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }
  const production = {
    VERCEL_ENV: 'production',
    NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
  }

  it('gives the URL and secret key where privileged code may run', () => {
    expect(
      supabaseAdminConfig({ ...production, SUPABASE_SECRET_KEY: SECRET }),
    ).toEqual({ url: PROD_URL, key: SECRET })
    expect(
      supabaseAdminConfig({ ...local, SUPABASE_SECRET_KEY: SECRET }),
    ).toEqual({ url: 'http://127.0.0.1:54321', key: SECRET })
  })

  it('throws without a secret key, or with something else in its place', () => {
    expect(() => supabaseAdminConfig(production)).toThrow(
      'SUPABASE_SECRET_KEY missing or not a secret key',
    )
    expect(() =>
      supabaseAdminConfig({ ...production, SUPABASE_SECRET_KEY: KEY }),
    ).toThrow('SUPABASE_SECRET_KEY missing or not a secret key')
  })

  it('throws wherever privileged code may not run, naming no value', () => {
    for (const env of [
      { VERCEL_ENV: 'preview', NEXT_PUBLIC_SUPABASE_URL: STAGING_URL },
      { NEXT_PUBLIC_SUPABASE_URL: STAGING_URL },
      { VERCEL: '1', ...local },
    ]) {
      let message = ''
      try {
        supabaseAdminConfig({ ...env, SUPABASE_SECRET_KEY: SECRET })
      } catch (e) {
        message = (e as Error).message
      }
      expect(message).toBe('Privileged Supabase access is not allowed here')
    }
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

  it('rejects an unknown Vercel environment', () => {
    for (const env of [{ VERCEL: '1' }, { VERCEL_ENV: 'qa' }]) {
      expect(() =>
        supabasePublicConfig({
          ...env,
          NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        }),
      ).toThrow(/Unknown Vercel environment/)
    }
  })

  it('requires a publishable key', () => {
    for (const key of ['', 'anon', 'sb_publishable_']) {
      expect(() =>
        supabasePublicConfig({
          VERCEL_ENV: 'preview',
          NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
        }),
      ).toThrow(/not a publishable key/)
    }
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

describe('browserSupabaseConfig', () => {
  // The browser bundle sees only NEXT_PUBLIC_* values, not VERCEL_ENV, so
  // it checks shape; which project a deployment uses is the build guard's
  // and the server's job.
  it('returns the pair for a hosted or local URL', () => {
    for (const url of [PROD_URL, STAGING_URL, 'http://127.0.0.1:54621']) {
      expect(
        browserSupabaseConfig({
          NEXT_PUBLIC_SUPABASE_URL: url,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        }),
      ).toEqual({ url, key: KEY })
    }
  })

  it('rejects a bad URL or anything but a publishable key', () => {
    const cases = [
      { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY },
      {
        NEXT_PUBLIC_SUPABASE_URL: 'https://evil.example',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      },
      { NEXT_PUBLIC_SUPABASE_URL: STAGING_URL },
      {
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_x',
      },
    ]
    for (const env of cases) {
      expect(() => browserSupabaseConfig(env)).toThrow(/NEXT_PUBLIC_SUPABASE/)
    }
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

  it('fails production without a real Turnstile site key', () => {
    const base = {
      VERCEL_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      ...FLOW_SECRET,
    }
    expect(deployEnvProblems(base)).toEqual([
      'NEXT_PUBLIC_TURNSTILE_SITE_KEY missing',
    ])
    for (const testKey of [
      '1x00000000000000000000AA',
      '2x00000000000000000000AB',
      '1x00000000000000000000BB',
      '2x00000000000000000000BB',
      '3x00000000000000000000FF',
    ]) {
      expect(
        deployEnvProblems({ ...base, NEXT_PUBLIC_TURNSTILE_SITE_KEY: testKey }),
      ).toEqual(['NEXT_PUBLIC_TURNSTILE_SITE_KEY is a Cloudflare test key'])
    }
  })

  it.each(['production', 'preview'])(
    '%s: a site key must have the live format',
    (VERCEL_ENV) => {
      const env = {
        VERCEL_ENV,
        NEXT_PUBLIC_SUPABASE_URL:
          VERCEL_ENV === 'production' ? PROD_URL : STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        ...(VERCEL_ENV === 'production' ? FLOW_SECRET : {}),
      }
      for (const bad of [
        '0x4short',
        '0xAAAAAAAAAAAAAAAA',
        'sitekey-123456789',
      ]) {
        expect(
          deployEnvProblems({ ...env, NEXT_PUBLIC_TURNSTILE_SITE_KEY: bad }),
        ).toEqual([
          'NEXT_PUBLIC_TURNSTILE_SITE_KEY is not a live site key (0x4…)',
        ])
      }
      expect(
        deployEnvProblems({ ...env, NEXT_PUBLIC_TURNSTILE_SITE_KEY: SITE_KEY }),
      ).toEqual([])
    },
  )

  it('a preview rejects a test site key but may have none', () => {
    const preview = {
      VERCEL_ENV: 'preview',
      NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
    }
    expect(deployEnvProblems(preview)).toEqual([])
    expect(
      deployEnvProblems({
        ...preview,
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      }),
    ).toEqual(['NEXT_PUBLIC_TURNSTILE_SITE_KEY is a Cloudflare test key'])
  })

  it('allows server credentials in production', () => {
    expect(
      deployEnvProblems({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: SITE_KEY,
        SUPABASE_SECRET_KEY: 'x',
        ...FLOW_SECRET,
      }),
    ).toEqual([])
  })

  it('does not apply outside Vercel', () => {
    expect(deployEnvProblems({})).toEqual([])
  })

  // #18 part B: the Google flow record is signed with AUTH_FLOW_SECRET.
  describe('AUTH_FLOW_SECRET', () => {
    const prod = {
      VERCEL_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: SITE_KEY,
    }
    const on = { googleSignInLive: true }
    const off = { googleSignInLive: false }
    const SECRET = 'a'.repeat(32)
    const PROBLEM = 'AUTH_FLOW_SECRET missing or shorter than 32 bytes'

    it('is required in production only once Google is live', () => {
      expect(deployEnvProblems(prod, off)).toEqual([])
      expect(deployEnvProblems(prod, on)).toEqual([PROBLEM])
      expect(
        deployEnvProblems({ ...prod, AUTH_FLOW_SECRET: SECRET }, on),
      ).toEqual([])
    })

    it('must be at least 32 bytes, and the problem never echoes it', () => {
      const short = 'b'.repeat(31)
      const problems = deployEnvProblems(
        { ...prod, AUTH_FLOW_SECRET: short },
        on,
      )
      expect(problems).toEqual([PROBLEM])
      expect(problems.join()).not.toContain(short)
      expect(authFlowSecretOf({ AUTH_FLOW_SECRET: short })).toBeNull()
      expect(authFlowSecretOf({ AUTH_FLOW_SECRET: SECRET })).toBe(SECRET)
      expect(authFlowSecretOf({})).toBeNull()
    })

    // Review round 3: one check for the pages, the privacy copy and the
    // actions. A preview never advertises Google, flag on or not.
    it('googleSignInAvailable: flag, secret, and production or a local stack', () => {
      const secret = { AUTH_FLOW_SECRET: SECRET }
      expect(googleSignInAvailable({ ...prod, ...secret }, true)).toBe(true)
      expect(googleSignInAvailable({ ...prod, ...secret }, false)).toBe(false)
      expect(googleSignInAvailable(prod, true)).toBe(false)
      expect(
        googleSignInAvailable(
          { ...prod, AUTH_FLOW_SECRET: 'b'.repeat(31) },
          true,
        ),
      ).toBe(false)
      for (const VERCEL_ENV of ['preview', 'development', 'other'])
        expect(
          googleSignInAvailable(
            {
              VERCEL: '1',
              VERCEL_ENV,
              NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
              ...secret,
            },
            true,
          ),
        ).toBe(false)
      const local = {
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        ...secret,
      }
      expect(googleSignInAvailable(local, true)).toBe(true)
      expect(
        googleSignInAvailable(
          { ...local, NEXT_PUBLIC_SUPABASE_URL: PROD_URL },
          true,
        ),
      ).toBe(false)
      // The shipped flag is on.
      expect(googleSignInAvailable({ ...prod, ...secret })).toBe(true)
      expect(googleSignInAvailable(prod)).toBe(false)
    })

    it('stays a credential a preview may not hold', () => {
      expect(
        deployEnvProblems(
          {
            VERCEL_ENV: 'preview',
            NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
            AUTH_FLOW_SECRET: SECRET,
          },
          on,
        ),
      ).toEqual(['Credentials in a preview: AUTH_FLOW_SECRET'])
    })

    it('the default reads the shipped flag (on), so production needs the secret', () => {
      expect(deployEnvProblems(prod)).toEqual([PROBLEM])
      expect(deployEnvProblems({ ...prod, AUTH_FLOW_SECRET: SECRET })).toEqual(
        [],
      )
    })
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
  it('reports only ok in production', () => {
    expect(
      health({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: SITE_KEY,
        SUPABASE_SECRET_KEY: 'x',
        ...FLOW_SECRET,
      }),
    ).toEqual({ status: 200, body: { ok: true } })
  })

  it('is 503 in production with an invalid config, still minimal', () => {
    expect(
      health({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
      }),
    ).toEqual({ status: 503, body: { ok: false } })
  })

  it('adds diagnostics in a valid preview', () => {
    expect(
      health({
        VERCEL_ENV: 'preview',
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      }),
    ).toEqual({
      status: 200,
      body: {
        ok: true,
        vercelEnv: 'preview',
        supabaseRef: 'stagstagstagstagstag',
        privileged: false,
      },
    })
  })

  it('is 503 for a preview holding a credential, never showing it', () => {
    const result = health({
      VERCEL_ENV: 'preview',
      NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY,
      CRON_SECRET: 'value-that-must-not-leak',
    })
    expect(result).toEqual({
      status: 503,
      body: {
        ok: false,
        vercelEnv: 'preview',
        supabaseRef: 'stagstagstagstagstag',
        privileged: true,
      },
    })
    expect(JSON.stringify(result)).not.toContain('value-that-must-not-leak')
  })

  it('is 503 on Vercel with an unknown environment', () => {
    expect(health({ VERCEL: '1' }).status).toBe(503)
  })

  it('is 200 for local development with local credentials', () => {
    expect(
      health({
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        SUPABASE_SECRET_KEY: 'x',
      }).status,
    ).toBe(200)
  })
})
