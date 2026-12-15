import { createServerClient } from '@supabase/ssr'
import { type NextRequest, NextResponse } from 'next/server'
import { supabasePublicConfig } from '@/lib/deploy-env'
import { PROTECTED_PREFIXES, isProtected, signInUrl } from '@/lib/auth/redirect'

// @supabase/ssr stores the session in cookies named sb-<ref>-auth-token
// (split into .0, .1, … when large).
const hasSessionCookie = (request: NextRequest) =>
  request.cookies.getAll().some(({ name }) => name.startsWith('sb-'))

/**
 * Runs on every page request (proxy.ts). Refreshes an expiring session,
 * so Server Components (which can't write cookies) see a valid one, and
 * sends signed-out visitors on a protected route to /sign-in?next=….
 */
export async function updateSession(
  request: NextRequest,
  protectedPrefixes: readonly string[] = PROTECTED_PREFIXES,
) {
  const needsUser = isProtected(request.nextUrl.pathname, protectedPrefixes)

  // No cookie means no session to refresh: skip the Supabase call for
  // anonymous visitors (and the env check, which CI's e2e job, with no
  // Supabase, relies on).
  if (!hasSessionCookie(request)) {
    return needsUser
      ? NextResponse.redirect(signInUrl(request.nextUrl))
      : NextResponse.next({ request })
  }

  let response = NextResponse.next({ request })
  const { url, key } = supabasePublicConfig(process.env)
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(toSet, headers) {
        // Update the request too, so the page rendered after this proxy
        // reads the refreshed tokens, then rebuild the response from it.
        for (const { name, value } of toSet) request.cookies.set(name, value)
        response = NextResponse.next({ request })
        for (const { name, value, options } of toSet) {
          response.cookies.set(name, value, options)
        }
        // no-store: a CDN must never serve one user's session cookie to another.
        for (const [k, v] of Object.entries(headers)) response.headers.set(k, v)
      },
    },
  })

  // getClaims() verifies the JWT (and refreshes it when expired);
  // getSession() would trust the cookie as-is. Nothing may run between
  // creating the client and this call.
  const { data } = await supabase.auth.getClaims()
  if (!data?.claims && needsUser) {
    const redirect = NextResponse.redirect(signInUrl(request.nextUrl))
    // Keep any cookie changes (e.g. a cleared stale session).
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie)
    return redirect
  }
  return response
}
