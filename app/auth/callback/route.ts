import { type NextRequest, NextResponse } from 'next/server'
import { parseLinkQuery } from '@/lib/auth/email-link'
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
 */
export async function GET(request: NextRequest) {
  const origin = siteOrigin(request.nextUrl, process.env)
  const redirect = (path: string) =>
    // 303: the next request is a GET. no-store: it may carry session
    // cookies. no-referrer: the URL held a code or token.
    NextResponse.redirect(new URL(path, origin), {
      status: 303,
      headers: {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })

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

// supabase-js names: <key>-code-verifier, <key>-flow-<id>-code-verifier
// and the index <key>-flows-code-verifier (possibly chunked: .0, .1, …).
const isPkceVerifier = (name: string) => /-code-verifier(\.\d+)?$/.test(name)
