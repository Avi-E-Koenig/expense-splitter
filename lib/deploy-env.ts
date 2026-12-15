/**
 * Which environment a deployment runs in, and the rules that keep previews
 * away from production (#3). Pure functions of an env object, so they are
 * unit-tested and shared by next.config.ts (build) and the app (runtime).
 */
import targets from '../supabase/targets.json'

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

/** Names (never values) of set variables that look like credentials. */
export function credentialNames(env: Env): string[] {
  return Object.keys(env)
    .filter((name) => Boolean(env[name]))
    .filter(
      (name) =>
        FORBIDDEN_OUTSIDE_PRODUCTION.has(name) ||
        (!name.startsWith('NEXT_PUBLIC_') && CREDENTIAL_NAME.test(name)),
    )
    .sort()
}

/**
 * Privileged code (secret key, cron, guest seeding) runs only in Vercel
 * production whose Supabase config validates, or against a local Supabase
 * stack. Anything else fails closed.
 */
export function canUsePrivileged(env: Env): boolean {
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'production') return supabaseConfigProblem(env) === null
  return vercelEnv === 'local' && supabaseRefOf(env) === 'local'
}

/**
 * The Supabase URL + publishable key for this deployment. Throws instead of
 * falling back: a preview without staging values must not reach production.
 */
export function supabasePublicConfig(env: Env): { url: string; key: string } {
  const problem = supabaseConfigProblem(env)
  if (problem) throw new Error(problem)
  return {
    url: env.NEXT_PUBLIC_SUPABASE_URL!,
    key: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  }
}

function supabaseConfigProblem(env: Env): string | null {
  const ref = supabaseRefOf(env)
  if (!ref || !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    return 'Supabase URL or publishable key missing or invalid'
  }
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'production' && ref !== SUPABASE_REFS.production) {
    return `Production must use the production Supabase project, not ${ref}`
  }
  if (vercelEnv !== 'production' && ref === SUPABASE_REFS.production) {
    return `A ${vercelEnv} deployment must not use the production Supabase project`
  }
  if (vercelEnv === 'preview' && ref !== SUPABASE_REFS.staging) {
    return `Previews must use the staging Supabase project, not ${ref}`
  }
  return null
}

/**
 * Build-time guard (next.config.ts): a hosted build with the wrong project
 * or a credential where none belongs fails instead of deploying.
 */
export function deployEnvProblems(env: Env): string[] {
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'unknown') return ['Unknown Vercel environment']
  if (vercelEnv !== 'production' && vercelEnv !== 'preview') return []
  const problems: string[] = []
  const configProblem = supabaseConfigProblem(env)
  if (configProblem) problems.push(configProblem)
  if (vercelEnv === 'preview') {
    const names = credentialNames(env)
    if (names.length) {
      problems.push(`Credentials in a preview: ${names.join(', ')}`)
    }
  }
  return problems
}

export type Health =
  | { ok: true }
  | {
      ok: true
      vercelEnv: VercelEnv
      supabaseRef: string | null
      privileged: boolean
    }

/**
 * /api/health body. Production reports availability only; other
 * environments add diagnostics for the smoke tests. Never a value.
 */
export function health(env: Env): Health {
  const vercelEnv = vercelEnvOf(env)
  if (vercelEnv === 'production') return { ok: true }
  return {
    ok: true,
    vercelEnv,
    supabaseRef: supabaseRefOf(env),
    privileged: credentialNames(env).length > 0,
  }
}
