import { cookies } from 'next/headers'
import type { NextRequest } from 'next/server'
import { sessionCookies } from './cookies'
import { createSessionClient } from './session-client'

// All three act as the signed-in user (publishable key, RLS applies).
// Create one per request: each reads that request's cookies.

/**
 * Server Components: read-only. They can't write cookies, so a refresh
 * here is dropped on purpose; the proxy refreshes the session before the
 * page renders.
 */
export async function createReadOnlyClient() {
  const cookieStore = await cookies()
  return createSessionClient({
    getAll: () => cookieStore.getAll(),
    setAll: () => {},
  })
}

/**
 * Server Actions: cookie writes go through next/headers, and a failure
 * throws instead of being swallowed. @supabase/ssr's cache headers can't
 * be set from an action; its response answers a POST, which shared caches
 * don't store.
 */
export async function createActionClient() {
  const cookieStore = await cookies()
  return createSessionClient({
    getAll: () => cookieStore.getAll(),
    setAll(toSet) {
      for (const { name, value, options } of toSet) {
        cookieStore.set(name, value, options)
      }
    },
  })
}

/**
 * Detached: no session in, no cookies out. For a call whose session must
 * be checked before anything is written, such as verifying a guest's
 * email link (#18); the caller commits a checked session itself.
 */
export function createDetachedClient() {
  return createSessionClient({ getAll: () => [], setAll: () => {} })
}

/**
 * Route Handlers: the handler builds its own response, so cookie writes
 * and cache headers are queued and copied onto it with apply().
 */
export function createRouteClient(request: NextRequest) {
  const session = sessionCookies(request)
  const supabase = createSessionClient(session.methods)
  return { supabase, apply: session.apply }
}
