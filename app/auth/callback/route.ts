import { type NextRequest, NextResponse } from 'next/server'
import { parseLinkQuery } from '@/lib/auth/email-link'
import {
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_PATH,
  type GoogleFlow,
  type GoogleOutcome,
  googleErrorOutcome,
  googleReturnPath,
  openGoogleFlow,
} from '@/lib/auth/google-flow'
import { type AuthErrorLike, isRetryable } from '@/lib/auth/forms'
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

  // With the flow cookie, a Google round trip, whose record must open
  // (google-flow.ts) or nothing is exchanged. An email link (token_hash)
  // is never Google's, even under a stale cookie; it isn't verified on GET.
  if (hadFlowCookie && !request.nextUrl.searchParams.has('token_hash')) {
    const flow = openGoogleFlow(
      request.cookies.get(GOOGLE_FLOW_COOKIE)?.value,
      request.cookies.getAll(),
    )
    if (!flow)
      return expireVerifiers(request, redirect('/sign-in?google=failed'))
    return google(request, flow, redirect)
  }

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
  // Failed: only the PKCE verifier goes (spent either way). Session
  // cookies are never touched here, so a valid session already in this
  // browser stays as it was.
  return refused(request, route, failed())
}

type Redirect = (path: string) => NextResponse

/**
 * A failed exchange: no session cookie is written, and the PKCE verifier
 * cookies are expired explicitly. @supabase/ssr buffers supabase-js's
 * removal of a spent verifier until an auth event, and a failed exchange
 * emits none, so apply() alone could leave it behind.
 */
function refused(
  request: NextRequest,
  route: ReturnType<typeof createRouteClient> | undefined,
  response: NextResponse,
) {
  return expireVerifiers(
    request,
    route ? route.apply(response, isPkceVerifier) : response,
  )
}

function expireVerifiers(request: NextRequest, response: NextResponse) {
  for (const { name } of request.cookies.getAll()) {
    if (isPkceVerifier(name))
      response.cookies.set(name, '', { path: '/', maxAge: 0 })
  }
  return response
}

/**
 * A Google round trip: a sign-in, or a guest's link (linkIdentity), whose
 * sealed record opened (so it is this flow's, unedited).
 * - ?error=… (cancelled at Google, or Auth refused the link): back to the
 *   page it started from with ?google=<outcome>; no session is touched.
 * - ?code=…: exchanged with the record's PKCE flow id only. A sign-in
 *   keeps the session. A link refreshes the session (after clearing
 *   password_pending, D6: Google is a way back in) and keeps it only if
 *   the refreshed user is the guest from before the redirect and no
 *   longer anonymous; otherwise the new session is revoked, its cookies
 *   never written, and the guest's own session stays.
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
  if (params.has('error') || codes.length !== 1 || !codes[0]) {
    const outcome = params.has('error') ? googleErrorOutcome(params) : 'failed'
    return expireVerifiers(request, back(outcome))
  }

  let route: ReturnType<typeof createRouteClient> | undefined
  try {
    route = createRouteClient(request)
    const auth = route.supabase.auth
    const { data, error } = await auth.exchangeCodeForSession(codes[0], {
      flowId: flow.flow,
    })
    const session = data?.session
    if (!error && session && data.user) {
      if (flow.mode === 'sign-in') return route.apply(redirect(flow.next))
      // is_anonymous must be present and false: a missing flag isn't proof.
      const isGuest = (user: { id?: string; is_anonymous?: boolean } | null) =>
        user?.id === flow.guest && user.is_anonymous === false
      if (!isGuest(data.user)) {
        await revoke(auth, session.access_token)
        return refused(request, route, back('failed'))
      }
      if (data.user.user_metadata?.password_pending === true) {
        // Best effort: if it fails, the account is saved all the same and
        // the proxy asks for a password, as after an email save.
        try {
          await auth.updateUser({ data: { password_pending: null } })
        } catch {}
      }
      // Always: the JWT kept must be one Auth issued after the link, and
      // it must still name the guest, not anonymous.
      let refreshed: Awaited<ReturnType<typeof auth.refreshSession>> | null =
        null
      try {
        refreshed = await auth.refreshSession()
      } catch {}
      const fresh = refreshed?.error ? null : refreshed?.data
      if (!fresh?.session || !isGuest(fresh.user)) {
        await revoke(auth, fresh?.session?.access_token ?? session.access_token)
        return refused(request, route, back('failed'))
      }
      return route.apply(redirect(flow.next))
    }
  } catch {
    // Misconfiguration or a network failure: the same outcome.
  }
  return refused(request, route, back('failed'))
}

type Auth = ReturnType<typeof createRouteClient>['supabase']['auth']

/**
 * Revokes a session the callback won't keep. A transient failure (Auth
 * unreachable, 5xx, 429, a throw) is retried a bounded number of times; a
 * failure that persists is logged without the token. The caller never
 * writes that session's cookies either way.
 */
async function revoke(auth: Auth, accessToken: string) {
  let last: AuthErrorLike | null = null
  for (let attempt = 0; attempt < REVOKE_ATTEMPTS; attempt++) {
    try {
      const { error } = await auth.admin.signOut(accessToken, 'local')
      if (!error) return true
      last = error
      if (!isRetryable(error)) break
    } catch (e) {
      last = { name: e instanceof Error ? e.name : 'Error' }
    }
  }
  console.error('google link: revoking a refused session failed', {
    name: last?.name,
    code: last?.code,
    status: last?.status,
  })
  return false
}

const REVOKE_ATTEMPTS = 3

// supabase-js names: <key>-code-verifier, <key>-flow-<id>-code-verifier
// and the index <key>-flows-code-verifier (possibly chunked: .0, .1, …).
const isPkceVerifier = (name: string) => /-code-verifier(\.\d+)?$/.test(name)
