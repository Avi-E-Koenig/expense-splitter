import { type NextRequest, NextResponse } from 'next/server'
import {
  EMAIL_FLOW_COOKIE,
  EMAIL_FLOW_PATH,
  openEmailFlow,
} from '@/lib/auth/email-flow'
import { parseLinkQuery } from '@/lib/auth/email-link'
import {
  FIXED_VERIFIER,
  flowIndexWithout,
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_PATH,
  type GoogleFlow,
  type GoogleOutcome,
  googleErrorOutcome,
  googleReturnPath,
  legacyVerifierName,
  openGoogleFlow,
  verifierCookieOf,
} from '@/lib/auth/google-flow'
import { type AuthErrorLike, isRetryable } from '@/lib/auth/forms'
import { siteOrigin } from '@/lib/auth/redirect'
import { authFlowSecretOf } from '@/lib/deploy-env'
import { serverCookieOptions } from '@/lib/supabase/cookie-options'
import { createRouteClient } from '@/lib/supabase/server'

/**
 * Where Supabase sends the user back (the only URL on the prod allow-list).
 * - ?code=…               OAuth and same-browser PKCE links: exchanged here.
 *                          Only the browser holding the code verifier can,
 *                          and an email flow's only with its record
 *                          (es-email-flow, #133).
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
  const redirect = (path: string) =>
    // 303: the next request is a GET. no-store: it may carry session
    // cookies. no-referrer: the URL held a code or token. The empty
    // fragment: a Location without one makes the browser carry this URL's
    // over, and Supabase puts an OAuth error in both the query and the
    // fragment, so HashError would show a false banner next to our own
    // notice (#161). An explicit '#' replaces it; a next with its own
    // fragment (safeNext keeps one) already does.
    NextResponse.redirect(
      new URL(path.includes('#') ? path : `${path}#`, origin),
      {
        status: 303,
        headers: {
          'Cache-Control': 'private, no-store',
          'Referrer-Policy': 'no-referrer',
        },
      },
    )

  // With the flow cookie, a Google round trip, whose record must open
  // (google-flow.ts) or nothing is exchanged. An email link (token_hash)
  // is never Google's and isn't verified on GET: it leaves the record in
  // place, so a Google code arriving after it still gets the Google checks.
  if (
    request.cookies.has(GOOGLE_FLOW_COOKIE) &&
    !request.nextUrl.searchParams.has('token_hash')
  ) {
    const flow = openGoogleFlow(
      request.cookies.get(GOOGLE_FLOW_COOKIE)?.value,
      request.cookies.getAll(),
      authFlowSecretOf(process.env),
    )
    // Unopened, its flow id isn't trusted: no verifier is touched.
    if (!flow) return spent(redirect('/sign-in?google=failed'))
    return google(request, flow, (path) => spent(redirect(path)))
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

  // Named before the exchange, which writes cookie changes onto the request.
  const spentVerifiers = fixedVerifiers(request)
  // No flow id: supabase-js reads the fixed <key>-code-verifier, which the
  // browser can write. It is spent only if the email flow record opens
  // against it (email-flow.ts): the Google actions keep their verifier out
  // of the fixed key, and a Google verifier put back there by someone else
  // has no record, so a Google code is never exchanged here, without the
  // Google checks (#133). Refused: nothing is exchanged, and the record
  // and the unproven verifier go, as after a failed exchange.
  if (
    !openEmailFlow(
      request.cookies.get(EMAIL_FLOW_COOKIE)?.value,
      request.cookies.getAll(),
      authFlowSecretOf(process.env),
    )
  )
    return emailSpent(expire(failed(), spentVerifiers))
  try {
    const route = createRouteClient(request)
    const { data, error } = await route.supabase.auth.exchangeCodeForSession(
      link.code,
    )
    // supabase-js marks a reset's PKCE flow in the stored verifier and
    // returns it as data.redirectType (not in its types yet). A caller's
    // ?type= never counts here.
    const redirectType = (data as { redirectType?: string | null } | null)
      ?.redirectType
    const to = redirectType === 'recovery' ? '/update-password' : link.next
    if (!error) return emailSpent(route.apply(redirect(to)))
  } catch {
    // Misconfiguration or a network failure: the same generic error.
  }
  // Failed: only the verifier this exchange used goes (spent either way).
  // No queued cookie is applied, so a session already in this browser
  // stays as it was.
  return emailSpent(expire(failed(), spentVerifiers))
}

type Redirect = (path: string) => NextResponse

/** The Google flow record is read once: deleted with its own path. */
function spent(response: NextResponse) {
  response.cookies.set(GOOGLE_FLOW_COOKIE, '', {
    path: GOOGLE_FLOW_PATH,
    maxAge: 0,
  })
  return response
}

/** The email flow record is read once too: deleted with its own path. */
function emailSpent(response: NextResponse) {
  response.cookies.set(EMAIL_FLOW_COOKIE, '', {
    path: EMAIL_FLOW_PATH,
    maxAge: 0,
  })
  return response
}

/**
 * Expires the named verifier cookies explicitly. @supabase/ssr buffers
 * supabase-js's removal of a spent verifier until an auth event, and a
 * failed exchange emits none.
 */
function expire(response: NextResponse, names: string[]) {
  for (const name of names)
    response.cookies.set(name, '', { path: '/', maxAge: 0 })
  return response
}

/** The fixed verifier (the one an exchange without a flow id spends). */
const fixedVerifiers = (request: NextRequest) =>
  request.cookies
    .getAll()
    .map((c) => c.name)
    .filter((name) => FIXED_VERIFIER.test(name))

/** @supabase/ssr's cookie lifetime (400 days), for a rewritten index. */
const VERIFIER_MAX_AGE = 400 * 24 * 60 * 60

/**
 * What a refused Google flow spends, as supabase-js's removePKCEVerifier
 * would: its slot, the fixed key only while it mirrors that slot, and its
 * id in the pending-flow index (the other ids kept; the index removed
 * once empty). Another tab's flow and an unrelated reset stay.
 */
function spendFlow(request: NextRequest, flowId: string) {
  const cookies = request.cookies.getAll()
  const slot = verifierCookieOf(cookies, flowId)
  if (!slot) return (response: NextResponse) => response
  const legacy = legacyVerifierName(slot.name, flowId)
  const names =
    request.cookies.get(legacy)?.value === slot.value
      ? [slot.name, legacy]
      : [slot.name]
  const index = flowIndexWithout(cookies, slot.name, flowId)
  return (response: NextResponse) => {
    if (index?.value === null) names.push(index.name)
    else if (index) {
      const base = serverCookieOptions(process.env)
      response.cookies.set(index.name, index.value, {
        path: base.path,
        sameSite: base.sameSite,
        secure: base.secure,
        maxAge: VERIFIER_MAX_AGE,
      })
    }
    return expire(response, names)
  }
}

/**
 * A Google round trip: a sign-in, or a guest's link (linkIdentity), whose
 * signed record opened (so it is this flow's, unedited, unexpired).
 * - ?error=… (cancelled at Google, or Auth refused the link): back to the
 *   page it started from with ?google=<outcome>; no session is touched.
 * - ?code=…: exchanged with the record's PKCE flow id only. A sign-in
 *   keeps the session. A link clears password_pending (D6: Google is a
 *   way back in), always refreshes the session and keeps it only if the
 *   exchanged and the refreshed user are the guest from before the
 *   redirect, no longer anonymous. Otherwise the new session is revoked,
 *   its cookies never written, and the guest's own session stays. If the
 *   exchange passed but the refresh didn't, Auth has already converted
 *   the account: that says so (unfinished), not "nothing changed".
 * Every refusal spends only this flow (spendFlow).
 */
async function google(
  request: NextRequest,
  flow: GoogleFlow,
  redirect: Redirect,
): Promise<NextResponse> {
  const params = request.nextUrl.searchParams
  // Read before the exchange: the route client writes supabase-js's
  // cookie changes back onto the request.
  const spend = spendFlow(request, flow.flow)
  const refuse = (outcome: GoogleOutcome) =>
    spend(
      redirect(
        `${outcome === 'unfinished' ? '/sign-in' : googleReturnPath(flow.mode)}?google=${outcome}`,
      ),
    )
  const codes = params.getAll('code')
  if (params.has('error') || codes.length !== 1 || !codes[0])
    return refuse(params.has('error') ? googleErrorOutcome(params) : 'failed')

  try {
    const route = createRouteClient(request)
    const auth = route.supabase.auth
    const { data, error } = await auth.exchangeCodeForSession(codes[0], {
      flowId: flow.flow,
    })
    const session = data?.session
    if (error || !session || !data.user) return refuse('failed')
    if (flow.mode === 'sign-in') return route.apply(redirect(flow.next))
    // is_anonymous must be present and false: a missing flag isn't proof.
    const isGuest = (user: { id?: string; is_anonymous?: boolean } | null) =>
      user?.id === flow.guest && user.is_anonymous === false
    if (!isGuest(data.user)) {
      await revoke(auth, session.access_token)
      return refuse('failed')
    }
    if (data.user.user_metadata?.password_pending === true) {
      // Best effort: if it fails, the account is saved all the same and
      // the proxy asks for a password, as after an email save.
      try {
        await auth.updateUser({ data: { password_pending: null } })
      } catch {}
    }
    // Always: the JWT kept must be one Auth issued after the link, and it
    // must still name the guest, not anonymous.
    let refreshed: Awaited<ReturnType<typeof auth.refreshSession>> | null = null
    try {
      refreshed = await auth.refreshSession()
    } catch {}
    const fresh = refreshed?.error ? null : refreshed?.data
    if (!fresh?.session || !isGuest(fresh.user)) {
      await revoke(auth, fresh?.session?.access_token ?? session.access_token)
      return refuse('unfinished')
    }
    return route.apply(redirect(flow.next))
  } catch {
    // Misconfiguration or a network failure: the same outcome.
    return refuse('failed')
  }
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
