import { createServerClient } from '@supabase/ssr'
import { type NextRequest, NextResponse } from 'next/server'
import { supabasePublicConfig } from '@/lib/deploy-env'
import {
  PROTECTED_PREFIXES,
  isProtected,
  signInUrl,
  siteOrigin,
} from '@/lib/auth/redirect'
import { isRetryable } from '@/lib/auth/forms'
import { serverCookieOptions } from './cookie-options'
import { sessionCookies } from './cookies'

// A protected page while Auth can't be asked: a short, uncached 503.
const tryAgain = () =>
  new NextResponse(
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>Try again</title><p>We couldn’t check your sign-in just now. Reload the page in a moment.</p></html>',
    {
      status: 503,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'retry-after': '5',
        'cache-control': 'private, no-store',
      },
    },
  )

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
  const toSignIn = () =>
    NextResponse.redirect(
      signInUrl(request.nextUrl, siteOrigin(request.nextUrl, process.env)),
    )

  // No cookie means no session to refresh: skip the Supabase call for
  // anonymous visitors (and the env check, which CI's e2e job, with no
  // Supabase, relies on).
  if (!hasSessionCookie(request)) {
    return needsUser ? toSignIn() : NextResponse.next({ request })
  }

  const { url, key } = supabasePublicConfig(process.env)
  const cookies = sessionCookies(request)
  const supabase = createServerClient(url, key, {
    cookieOptions: serverCookieOptions(process.env),
    cookies: cookies.methods,
  })

  // getClaims() verifies the JWT (and refreshes it when expired);
  // getSession() would trust the cookie as-is. Nothing may run between
  // creating the client and this call.
  const { data, error } = await supabase.auth.getClaims()
  // Every response carries the cookie changes (a refreshed or cleared
  // session) and the no-store headers that come with them.
  if (!data?.claims && needsUser) {
    // Auth unreachable, failing or rate-limiting says nothing about the
    // session: neither let the page run nor send the visitor to sign in.
    if (error && isRetryable(error)) return cookies.apply(tryAgain())
    return cookies.apply(toSignIn())
  }
  // Built after getClaims(), so the page sees the refreshed cookies.
  return cookies.apply(NextResponse.next({ request }))
}
