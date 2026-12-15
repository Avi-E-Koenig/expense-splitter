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

  try {
    const { supabase, apply } = createRouteClient(request)
    const { error } = await supabase.auth.exchangeCodeForSession(link.code)
    return error ? failed() : apply(redirect(link.next))
  } catch {
    // Misconfiguration or a network failure: the same generic error.
    return failed()
  }
}
