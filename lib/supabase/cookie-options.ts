import type { CookieOptionsWithName } from '@supabase/ssr'
import { vercelEnvOf } from '@/lib/deploy-env'

/**
 * Session cookie options for every Supabase client. @supabase/ssr's
 * defaults (path "/", SameSite Lax, 400 days) stay; we add Secure where
 * the site is served over https, so a stray http request never carries
 * the session. Not locally: e2e runs on http://localhost.
 */
const options = (secure: boolean): CookieOptionsWithName => ({
  path: '/',
  sameSite: 'lax',
  secure,
})

/** Server side: every Vercel deployment is https; local is not. */
export const serverCookieOptions = (env: Record<string, string | undefined>) =>
  options(vercelEnvOf(env) !== 'local')

/** Browser side: the page's own protocol. */
export const browserCookieOptions = (protocol: string) =>
  options(protocol === 'https:')
