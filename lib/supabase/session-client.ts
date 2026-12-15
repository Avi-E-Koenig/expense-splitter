import {
  type CookieMethodsServer,
  type CookieOptions,
  createServerClient,
} from '@supabase/ssr'
import { supabasePublicConfig } from '@/lib/deploy-env'
import { serverCookieOptions } from './cookie-options'

type Cookie = { name: string; value: string; options: CookieOptions }

// The session's own cookies (sb-<ref>-auth-token, chunked .0, .1, …), not
// the PKCE verifier.
const SESSION_COOKIE = /^sb-[^.]+-auth-token(\.\d+)?$/
const isSessionDeletion = ({ name, value, options }: Cookie) =>
  SESSION_COOKIE.test(name) && (value === '' || options.maxAge === 0)

// Auth couldn't answer the refresh: not a verdict on the session.
const unanswered = (status: number) =>
  status === 429 || status === 408 || status >= 500

/**
 * Every server-side Supabase client (server.ts, the proxy): the app's
 * cookie options, plus one guard. auth-js signs a session out when a
 * refresh fails with anything but a network error or a 5xx, so a 429 or
 * 408 from Auth (it couldn't answer, the session may be fine) deleted the
 * session cookies. The client's fetch notes when the last refresh went
 * unanswered, and its cookie writes then drop session-cookie deletions:
 * the visitor keeps the session and the next request tries again. A
 * refresh Auth rejects (revoked, expired) still clears them, and so does
 * sign-out (no refresh involved).
 */
export function createSessionClient(cookies: CookieMethodsServer) {
  const { url, key } = supabasePublicConfig(process.env)
  let lastRefreshUnanswered = false
  const guardedFetch: typeof fetch = async (input, init) => {
    // Looked up per call, so a test's stubbed fetch is used.
    const response = await globalThis.fetch(input, init)
    const target = input instanceof Request ? input.url : String(input)
    if (target.includes('/auth/v1/token?grant_type=refresh_token')) {
      lastRefreshUnanswered = unanswered(response.status)
    }
    return response
  }
  return createServerClient(url, key, {
    cookieOptions: serverCookieOptions(process.env),
    global: { fetch: guardedFetch },
    cookies: {
      getAll: cookies.getAll,
      setAll(toSet, headers) {
        const kept = lastRefreshUnanswered
          ? toSet.filter((c) => !isSessionDeletion(c))
          : toSet
        cookies.setAll?.(kept, headers)
      },
    },
  })
}
