import { type NextRequest, NextResponse } from 'next/server'
import {
  GROUPS_PATH,
  PROTECTED_PREFIXES,
  homeGoesToGroups,
  isProtected,
  signInUrl,
  siteOrigin,
} from '@/lib/auth/redirect'
import { isRetryable } from '@/lib/auth/forms'
import {
  PASSWORD_PENDING_URL,
  gatesPath,
  passwordPending,
} from '@/lib/auth/password-pending'
import { sessionCookies } from './cookies'
import { createSessionClient } from './session-client'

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

  const cookies = sessionCookies(request)
  const supabase = createSessionClient(cookies.methods)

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
  // A converted guest sets a password before anything else (#18, D6).
  // UX enforcement only: see password-pending.ts.
  if (
    passwordPending(data?.claims) &&
    gatesPath(request.method, request.nextUrl.pathname) &&
    (await stillPending(supabase))
  ) {
    const origin = siteOrigin(request.nextUrl, process.env)
    return cookies.apply(
      NextResponse.redirect(new URL(PASSWORD_PENDING_URL, origin)),
    )
  }
  // An account's home is its groups (#130): the landing page has no way
  // there. Guests keep the landing page (its "Save your demo" pitch).
  if (homeGoesToGroups(request, data?.claims)) {
    const origin = siteOrigin(request.nextUrl, process.env)
    const response = NextResponse.redirect(new URL(GROUPS_PATH, origin))
    // Depends on the session: never cached and served to a visitor.
    response.headers.set('Cache-Control', 'private, no-store')
    return cookies.apply(response)
  }
  // Built after getClaims(), so the page sees the refreshed cookies.
  return cookies.apply(NextResponse.next({ request }))
}

/**
 * The JWT says a password is pending; does Auth still? After the password
 * is saved, the action refreshes the JWT, but if that refresh failed the
 * old token would keep the gate shut until it expired. Auth's answer wins:
 * a cleared flag refreshes the session (the new cookies go out with this
 * response). If Auth can't answer, the gate holds: it's only UX.
 */
async function stillPending(supabase: ReturnType<typeof createSessionClient>) {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user || passwordPending(data.user)) return true
  await supabase.auth.refreshSession()
  return false
}
