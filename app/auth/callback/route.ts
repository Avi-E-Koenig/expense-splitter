import { type NextRequest, NextResponse } from 'next/server'
import { parseLinkQuery } from '@/lib/auth/email-link'
import {
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_PATH,
  type GoogleFlow,
  type GoogleOutcome,
  googleErrorOutcome,
  googleReturnPath,
  parseGoogleFlow,
} from '@/lib/auth/google-flow'
import { siteOrigin } from '@/lib/auth/redirect'
import { createRouteClient } from '@/lib/supabase/server'

/**
 * Where Supabase sends the user back (the only URL on the prod allow-list).
 * - ?code=…               OAuth and same-browser PKCE links: exchanged here.
 *                          Only the browser holding the code verifier can.
 * - ?token_hash=…&type=…  email links that work on any device: NOT used on
 *                          GET (a mail scanner or a forged link would sign
 *                          someone in). Forwarded to /auth/confirm, where a
 *                          button POSTs it.
 * - anything else          /sign-in?error=link, never echoing Supabase.
 *
 * A Google round trip (#18) also brings the es-google-flow cookie the
 * Google action set: see google()'s comment.
 */
export async function GET(request: NextRequest) {
  const origin = siteOrigin(request.nextUrl, process.env)
  const flow = parseGoogleFlow(request.cookies.get(GOOGLE_FLOW_COOKIE)?.value)
  const hadFlowCookie = request.cookies.has(GOOGLE_FLOW_COOKIE)
  const redirect = (path: string) => {
    // 303: the next request is a GET. no-store: it may carry session
    // cookies. no-referrer: the URL held a code or token.
    const response = NextResponse.redirect(new URL(path, origin), {
      status: 303,
      headers: {
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })
    // The flow cookie is read once, whatever the outcome.
    if (hadFlowCookie)
      response.cookies.set(GOOGLE_FLOW_COOKIE, '', {
        path: GOOGLE_FLOW_PATH,
        maxAge: 0,
      })
    return response
  }

  // An email link (token_hash) is never Google's, even with a stale cookie.
  if (flow && !request.nextUrl.searchParams.has('token_hash'))
    return google(request, flow, redirect)

  const link = parseLinkQuery(request.nextUrl.searchParams)
  const failed = () => {
    const query = new URLSearchParams({ error: 'link' })
    if (link.kind !== 'invalid' && link.next !== '/')
      query.set('next', link.next)
    return redirect(`/sign-in?${query}`)
  }

  if (link.kind === 'token') {
    const query = new URLSearchParams({
      token_hash: link.tokenHash,
      type: link.type,
    })
    if (link.next !== '/') query.set('next', link.next)
    return redirect(`/auth/confirm?${query}`)
  }
  if (link.kind === 'invalid') return failed()

  let route: ReturnType<typeof createRouteClient> | undefined
  try {
    route = createRouteClient(request)
    const { data, error } = await route.supabase.auth.exchangeCodeForSession(
      link.code,
    )
    // supabase-js marks a reset's PKCE flow in the stored verifier and
    // returns it as data.redirectType (not in its types yet). A caller's
    // ?type= never counts here.
    const redirectType = (data as { redirectType?: string | null } | null)
      ?.redirectType
    const to = redirectType === 'recovery' ? '/update-password' : link.next
    if (!error) return route.apply(redirect(to))
  } catch {
    // Misconfiguration or a network failure: the same generic error.
  }
  // Failed: apply only the removal of the PKCE verifier (spent either
  // way). Session cookies are never touched here, so a valid session
  // already in this browser stays as it was.
  return route ? route.apply(failed(), isPkceVerifier) : failed()
}

type Redirect = (path: string) => NextResponse

/**
 * A Google round trip: a sign-in, or a guest's link (linkIdentity).
 * - ?error=… (cancelled at Google, or Auth refused the link): back to the
 *   page it started from with ?google=<outcome>; no session is touched.
 * - ?code=…: exchanged. A sign-in keeps the session. A link keeps it only
 *   if it's the same guest (the id from before the redirect) and no longer
 *   anonymous; otherwise the new session is revoked, its cookies never
 *   written, and the guest's own session stays. A link also clears
 *   password_pending (D6): Google is a way back in, so no password is
 *   needed, and the refreshed JWT stops the proxy's password redirect.
 */
async function google(
  request: NextRequest,
  flow: GoogleFlow,
  redirect: Redirect,
): Promise<NextResponse> {
  const params = request.nextUrl.searchParams
  const back = (outcome: GoogleOutcome) =>
    redirect(`${googleReturnPath(flow.mode)}?google=${outcome}`)
  const codes = params.getAll('code')
  if (params.has('error') || codes.length !== 1 || !codes[0])
    return back(params.has('error') ? googleErrorOutcome(params) : 'failed')

  let route: ReturnType<typeof createRouteClient> | undefined
  try {
    route = createRouteClient(request)
    const auth = route.supabase.auth
    const { data, error } = await auth.exchangeCodeForSession(codes[0])
    const session = data?.session
    if (!error && session && data.user) {
      if (flow.mode === 'sign-in') {
        // A reset's PKCE code under a stale cookie still sets a password.
        const redirectType = (data as { redirectType?: string | null })
          .redirectType
        const to = redirectType === 'recovery' ? '/update-password' : flow.next
        return route.apply(redirect(to))
      }
      // is_anonymous must be present and false: a missing flag isn't proof.
      if (data.user.id !== flow.guest || data.user.is_anonymous !== false) {
        await auth.admin.signOut(session.access_token, 'local')
        return route.apply(back('failed'), isPkceVerifier)
      }
      if (data.user.user_metadata?.password_pending === true) {
        // Best effort: if it fails, the account is saved all the same and
        // the proxy asks for a password, as after an email save.
        try {
          const cleared = await auth.updateUser({
            data: { password_pending: null },
          })
          if (!cleared.error) await auth.refreshSession()
        } catch {}
      }
      return route.apply(redirect(flow.next))
    }
  } catch {
    // Misconfiguration or a network failure: the same outcome.
  }
  return route ? route.apply(back('failed'), isPkceVerifier) : back('failed')
}

// supabase-js names: <key>-code-verifier, <key>-flow-<id>-code-verifier
// and the index <key>-flows-code-verifier (possibly chunked: .0, .1, …).
const isPkceVerifier = (name: string) => /-code-verifier(\.\d+)?$/.test(name)
