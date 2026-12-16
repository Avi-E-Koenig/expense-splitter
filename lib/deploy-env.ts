/**
 * Which environment a deployment runs in, and the rules that keep previews
 * away from production (#3). Pure functions of an env object, so they are
 * unit-tested and shared by next.config.ts (build) and the app (runtime).
 */
import targets from '../supabase/targets.json'
import { GOOGLE_SIGN_IN_LIVE } from './features'

type Env = Record<string, string | undefined>

/** Credentials the app or its tooling knows about. None may reach a preview. */
const FORBIDDEN_OUTSIDE_PRODUCTION = new Set([
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_DB_PASSWORD',
  'SUPABASE_ACCESS_TOKEN',
  'CRON_SECRET',
  'CURRENCY_API_KEY',
  'TURNSTILE_SECRET_KEY',
  'SMTP_PASSWORD',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'VERCEL_TOKEN',
  'VERCEL_AUTOMATION_BYPASS_SECRET',
])
/** Catches credentials added later under a new name. */
const CREDENTIAL_NAME =
  /SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ROLE|ACCESS_TOKEN|DATABASE_URL|POSTGRES_/

/**
 * API key and token names. In a browser variable always a leak; server-side
 * a credential too, except Vercel's own listed system tokens
 * (VERCEL_SYSTEM_TOKENS). PUBLISHABLE_KEY and SITE_KEY pass.
 */
const API_KEY_OR_TOKEN_NAME = /API_KEY|TOKEN/
/** Values that must never ship in a NEXT_PUBLIC_* (browser) variable. */
const SECRET_VALUE = /^sb_secret_|^eyJ[\w-]*\.eyJ[\w-]*\.[\w-]*$/
const PUBLISHABLE_KEY = /^sb_publishable_[\w-]+$/

const TURNSTILE_TEST_KEY = /^[123]x0+[A-F]{2}$/
// A live site key: "0x4" then base64url-ish characters.
const TURNSTILE_LIVE_KEY = /^0x4[\w-]{10,}$/
const HOSTED_SUPABASE_HOST = /^([a-z0-9]{20})\.supabase\.co$/
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])

export const SUPABASE_REFS = {
  production: targets.production,
  staging: targets.staging,
} as const

export type VercelEnv =
  'production' | 'preview' | 'development' | 'local' | 'unknown'

/**
 * 'local' only when neither VERCEL nor VERCEL_ENV is set. On Vercel (or
 * with an unrecognised VERCEL_ENV) anything but a known value is
 * 'unknown', which every check treats as a failure, never as local.
 */
export function vercelEnvOf(env: Env): VercelEnv {
  const value = env.VERCEL_ENV
  if (
    value === 'production' ||
    value === 'preview' ||
    value === 'development'
  ) {
    return value
  }
  return !value && !env.VERCEL ? 'local' : 'unknown'
}

/**
 * Hosted project ref, 'local' for a local stack, null if unset or not a
 * bare origin. A hosted URL must be https with no credentials, port, path,
 * query or fragment; a local one may use http and a port.
 */
export function supabaseRefOf(env: Env): string | null {
  const raw = env.NEXT_PUBLIC_SUPABASE_URL
  if (!raw || !URL.canParse(raw)) return null
  const url = new URL(raw)
  const bareOrigin =
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash &&
    !raw.includes('?') &&
    !raw.includes('#')
  if (!bareOrigin) return null
  if (LOCAL_HOSTS.has(url.hostname)) {
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? 'local'
      : null
  }
  if (url.protocol !== 'https:' || url.port) return null
  return HOSTED_SUPABASE_HOST.exec(url.hostname)?.[1] ?? null
}

/**
 * Vercel's own system variables whose names look like a credential but
 * that Vercel itself injects into every deployment, previews included (#38).
 * By exact name: a new VERCEL_*_TOKEN is not trusted until it's listed.
 */
const VERCEL_SYSTEM_TOKENS = new Set([
  // Runtime: the deployment's OIDC identity token.
  'VERCEL_OIDC_TOKEN',
  // Build: Vercel's remote-cache token. Found by this rule in the preview
  // build of #98 (dpl_EjBQ4EBKWJppaFocuCiqJsJtVVVk).
  'VERCEL_ARTIFACTS_TOKEN',
])

/** Names (never values) of set variables that look like credentials. */
export function credentialNames(env: Env): string[] {
  return Object.keys(env)
    .filter((name) => Boolean(env[name]))
    .filter(
      (name) =>
        FORBIDDEN_OUTSIDE_PRODUCTION.has(name) ||
        (!name.startsWith('NEXT_PUBLIC_') &&
          (CREDENTIAL_NAME.test(name) ||
            (API_KEY_OR_TOKEN_NAME.test(name) &&
              !VERCEL_SYSTEM_TOKENS.has(name)))),
    )
    .sort()
}

/**
 * Names (never values) of NEXT_PUBLIC_* variables that look like a
 * credential: a known credential name behind the prefix, a secret-like
 * name, an API key or token name, a Supabase secret key or any JWT (the
 * legacy anon and service_role keys are both JWTs; we use neither).
 */
export function publicCredentialNames(env: Env): string[] {
  return Object.keys(env)
    .filter((name) => name.startsWith('NEXT_PUBLIC_') && Boolean(env[name]))
    .filter((name) => {
      const bare = name.slice('NEXT_PUBLIC_'.length)
      return (
        FORBIDDEN_OUTSIDE_PRODUCTION.has(bare) ||
        CREDENTIAL_NAME.test(bare) ||
        API_KEY_OR_TOKEN_NAME.test(bare) ||
        SECRET_VALUE.test(env[name]!.trim())
      )
    })
    .sort()
}

/**
 * Privileged code (secret key, cron, guest seeding) runs only in Vercel
 * production whose Supabase config validates, or against a local Supabase
 * stack. Anything else fails closed.
 */
export function canUsePrivileged(env: Env): boolean {
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'production') return publicConfigProblems(env).length === 0
  return vercelEnv === 'local' && supabaseRefOf(env) === 'local'
}

const SECRET_KEY = /^sb_secret_[\w-]+$/

/**
 * The Supabase URL + secret key, for lib/supabase/admin.ts only. Throws
 * unless canUsePrivileged (production with its own project, or a local
 * stack) and the key is a Supabase secret key. Messages name no value.
 */
export function supabaseAdminConfig(env: Env): { url: string; key: string } {
  if (!canUsePrivileged(env)) {
    throw new Error('Privileged Supabase access is not allowed here')
  }
  const key = env.SUPABASE_SECRET_KEY ?? ''
  if (!SECRET_KEY.test(key)) {
    throw new Error('SUPABASE_SECRET_KEY missing or not a secret key')
  }
  return { url: env.NEXT_PUBLIC_SUPABASE_URL!, key }
}

/** Whether supabaseAdminConfig would succeed (no value leaves). */
export function hasAdminConfig(env: Env): boolean {
  try {
    supabaseAdminConfig(env)
    return true
  } catch {
    return false
  }
}

/**
 * The Supabase URL + publishable key for this deployment. Throws instead of
 * falling back: a preview without staging values must not reach production.
 */
export function supabasePublicConfig(env: Env): { url: string; key: string } {
  const [problem] = publicConfigProblems(env)
  if (problem) throw new Error(problem)
  return {
    url: env.NEXT_PUBLIC_SUPABASE_URL!,
    key: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  }
}

/**
 * The same pair for the browser client. The browser bundle carries only
 * NEXT_PUBLIC_* values (not VERCEL_ENV), so this checks their shape; the
 * build guard and supabasePublicConfig on the server already pinned which
 * project this deployment may use.
 */
export function browserSupabaseConfig(env: Env): { url: string; key: string } {
  if (!supabaseRefOf(env)) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL missing or invalid')
  }
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? ''
  if (!PUBLISHABLE_KEY.test(key)) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY missing or not a publishable key',
    )
  }
  return { url: env.NEXT_PUBLIC_SUPABASE_URL!, key }
}

// Messages name variables and environments, never a value.
function supabaseConfigProblem(env: Env): string | null {
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'unknown') return 'Unknown Vercel environment'
  const ref = supabaseRefOf(env)
  if (!ref) return 'NEXT_PUBLIC_SUPABASE_URL missing or invalid'
  if (!PUBLISHABLE_KEY.test(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '')) {
    return 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY missing or not a publishable key'
  }
  if (vercelEnv === 'production' && ref !== SUPABASE_REFS.production) {
    return 'Production must use the production Supabase project'
  }
  if (vercelEnv !== 'production' && ref === SUPABASE_REFS.production) {
    return `A ${vercelEnv} deployment must not use the production Supabase project`
  }
  if (vercelEnv === 'preview' && ref !== SUPABASE_REFS.staging) {
    return 'Previews must use the staging Supabase project'
  }
  return null
}

function publicLeakProblems(env: Env): string[] {
  const leaked = publicCredentialNames(env)
  return leaked.length
    ? [`Credentials in public variables: ${leaked.join(', ')}`]
    : []
}

/** Everything wrong with the public Supabase config, leaks first. */
function publicConfigProblems(env: Env): string[] {
  const problem = supabaseConfigProblem(env)
  return [...publicLeakProblems(env), ...(problem ? [problem] : [])]
}

/** AUTH_FLOW_SECRET's minimum: 32 bytes (e.g. `openssl rand -base64 32`). */
export const AUTH_FLOW_SECRET_MIN_BYTES = 32

/**
 * The server-only key that signs the Google flow record (#18 part B), or
 * null when unset or shorter than 32 bytes. Never logged or echoed.
 */
export function authFlowSecretOf(env: Env): string | null {
  const value = env.AUTH_FLOW_SECRET ?? ''
  return Buffer.byteLength(value, 'utf8') >= AUTH_FLOW_SECRET_MIN_BYTES
    ? value
    : null
}

/**
 * Whether Google sign-in is offered and may start, here: the flag is on,
 * AUTH_FLOW_SECRET is set, and this is Vercel production or a local
 * build against a local stack (to try it). A preview (or anything else)
 * may hold no credential, so it never advertises Google. The pages, the
 * privacy copy and the actions all ask this one function.
 */
export function googleSignInAvailable(
  env: Env,
  live: boolean = GOOGLE_SIGN_IN_LIVE,
): boolean {
  if (!live || !authFlowSecretOf(env)) return false
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'production') return true
  return vercelEnv === 'local' && supabaseRefOf(env) === 'local'
}

/**
 * Build-time guard (next.config.ts): a hosted build with the wrong project
 * or a credential where none belongs fails instead of deploying.
 */
export function deployEnvProblems(
  env: Env,
  features: { googleSignInLive: boolean } = {
    googleSignInLive: GOOGLE_SIGN_IN_LIVE,
  },
): string[] {
  // Anything in NEXT_PUBLIC_* is inlined into the browser bundle, so a
  // credential there fails every build, local ones included.
  const leak = publicLeakProblems(env)
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'unknown') return ['Unknown Vercel environment', ...leak]
  if (vercelEnv !== 'production' && vercelEnv !== 'preview') return leak
  const problems = publicConfigProblems(env)
  // Production needs a live site key. A preview may go without (staging
  // Auth has CAPTCHA off), but a key it has must be live too. Cloudflare's
  // test keys ([123]x000…AA/BB/FF) always pass or fail: hosted Auth, with
  // the live secret, rejects every token they produce.
  const siteKey = env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ''
  if (!siteKey) {
    if (vercelEnv === 'production') {
      problems.push('NEXT_PUBLIC_TURNSTILE_SITE_KEY missing')
    }
  } else if (TURNSTILE_TEST_KEY.test(siteKey)) {
    problems.push('NEXT_PUBLIC_TURNSTILE_SITE_KEY is a Cloudflare test key')
  } else if (!TURNSTILE_LIVE_KEY.test(siteKey)) {
    problems.push(
      'NEXT_PUBLIC_TURNSTILE_SITE_KEY is not a live site key (0x4…)',
    )
  }
  // Google sign-in signs its flow record with AUTH_FLOW_SECRET: once the
  // flag is on, production can't build without one. Only production: a
  // preview may hold no credential, so Google stays unavailable there.
  if (
    vercelEnv === 'production' &&
    features.googleSignInLive &&
    !authFlowSecretOf(env)
  ) {
    problems.push(
      `AUTH_FLOW_SECRET missing or shorter than ${AUTH_FLOW_SECRET_MIN_BYTES} bytes`,
    )
  }
  if (vercelEnv === 'preview') {
    const names = credentialNames(env)
    if (names.length) {
      problems.push(`Credentials in a preview: ${names.join(', ')}`)
    }
  }
  return problems
}

export type HealthBody =
  | { ok: boolean }
  | {
      ok: boolean
      vercelEnv: VercelEnv
      supabaseRef: string | null
      privileged: boolean
    }

/**
 * /api/health: 200 when this deployment's config passes the same checks as
 * the build guard, 503 otherwise, so a smoke test or monitor catches a
 * deployment whose env changed after its build. Production reports only
 * ok; other environments add diagnostics. Never a value.
 */
export function health(env: Env): { status: 200 | 503; body: HealthBody } {
  const ok = deployEnvProblems(env).length === 0
  const status = ok ? 200 : 503
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'production') return { status, body: { ok } }
  return {
    status,
    body: {
      ok,
      vercelEnv,
      supabaseRef: supabaseRefOf(env),
      privileged: credentialNames(env).length > 0,
    },
  }
}
