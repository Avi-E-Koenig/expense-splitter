/**
 * What a deployment is wired to, safe to publish: the Supabase project ref
 * (already public in the browser bundle), the Vercel environment, and
 * whether any server secret is present. Never a value. The release and
 * preview smoke tests use it to prove a preview isn't talking to production.
 */

/** Server-only variables a Vercel preview must never receive (#3). */
const PRIVILEGED_VARS = [
  'SUPABASE_SECRET_KEY',
  'SUPABASE_DB_PASSWORD',
  'CRON_SECRET',
  'CURRENCY_API_KEY',
] as const

export type DeployEnv = {
  vercelEnv: string
  /** Hosted project ref, 'local' for a local stack, null if unset/unknown. */
  supabaseRef: string | null
  privileged: boolean
}

type Env = Record<string, string | undefined>

const HOSTED_SUPABASE_HOST = /^([a-z0-9]{20})\.supabase\.co$/
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])

function supabaseRefFrom(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) return null
  const { hostname } = new URL(url)
  if (LOCAL_HOSTS.has(hostname)) return 'local'
  return HOSTED_SUPABASE_HOST.exec(hostname)?.[1] ?? null
}

export function describeDeployEnv(env: Env): DeployEnv {
  return {
    vercelEnv: env.VERCEL_ENV || 'local',
    supabaseRef: supabaseRefFrom(env.NEXT_PUBLIC_SUPABASE_URL),
    privileged: PRIVILEGED_VARS.some((name) => Boolean(env[name])),
  }
}
