import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import type { NextRequest } from 'next/server'
import { supabasePublicConfig } from '@/lib/deploy-env'
import { serverCookieOptions } from './cookie-options'
import { sessionCookies } from './cookies'

// All three act as the signed-in user (publishable key, RLS applies).
// Create one per request: each reads that request's cookies.

/**
 * Server Components: read-only. They can't write cookies, so a refresh
 * here is dropped on purpose; the proxy refreshes the session before the
 * page renders.
 */
export async function createReadOnlyClient() {
  const { url, key } = supabasePublicConfig(process.env)
  const cookieStore = await cookies()
  return createServerClient(url, key, {
    cookieOptions: serverCookieOptions(process.env),
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: () => {},
    },
  })
}

/**
 * Server Actions: cookie writes go through next/headers, and a failure
 * throws instead of being swallowed. @supabase/ssr's cache headers can't
 * be set from an action; its response answers a POST, which shared caches
 * don't store.
 */
export async function createActionClient() {
  const { url, key } = supabasePublicConfig(process.env)
  const cookieStore = await cookies()
  return createServerClient(url, key, {
    cookieOptions: serverCookieOptions(process.env),
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(toSet) {
        for (const { name, value, options } of toSet) {
          cookieStore.set(name, value, options)
        }
      },
    },
  })
}

/**
 * Route Handlers: the handler builds its own response, so cookie writes
 * and cache headers are queued and copied onto it with apply().
 */
export function createRouteClient(request: NextRequest) {
  const { url, key } = supabasePublicConfig(process.env)
  const session = sessionCookies(request)
  const supabase = createServerClient(url, key, {
    cookieOptions: serverCookieOptions(process.env),
    cookies: session.methods,
  })
  return { supabase, apply: session.apply }
}
