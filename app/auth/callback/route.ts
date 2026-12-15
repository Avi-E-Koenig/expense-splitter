import type { EmailOtpType } from '@supabase/supabase-js'
import { type NextRequest, NextResponse } from 'next/server'
import { safeNext } from '@/lib/auth/redirect'
import { createClient } from '@/lib/supabase/server'

const EMAIL_TYPES: ReadonlySet<string> = new Set<EmailOtpType>([
  'signup',
  'email',
  'magiclink',
  'email_change',
  'invite',
  'recovery',
])

/**
 * Where Supabase sends the user back (the only URL on the prod allow-list):
 * - ?code=…               OAuth and same-browser PKCE email links
 * - ?token_hash=…&type=…  email links that work on any device (#17)
 * - ?error=…              Supabase reports a failure (e.g. expired link)
 * Sets the session cookies, then redirects to `next` (same-origin only).
 * Errors never echo Supabase's text: one generic "link" error for the page.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const code = params.get('code')
  const tokenHash = params.get('token_hash')
  const type = params.get('type')
  const next = safeNext(params.get('next'))
  const to = (path: string) =>
    // 303: the follow-up request is always a GET. no-store: the response
    // carries session cookies.
    NextResponse.redirect(new URL(path, request.nextUrl.origin), {
      status: 303,
      headers: { 'Cache-Control': 'no-store' },
    })
  const failed = () => {
    const query = new URLSearchParams({ error: 'link' })
    if (next !== '/') query.set('next', next)
    return to(`/sign-in?${query}`)
  }

  let ok = false
  if (!params.has('error') && code) {
    const supabase = await createClient()
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error
  } else if (
    !params.has('error') &&
    tokenHash &&
    type &&
    EMAIL_TYPES.has(type)
  ) {
    const supabase = await createClient()
    ok = !(
      await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: type as EmailOtpType,
      })
    ).error
  }
  if (!ok) return failed()
  // A password-reset link always lands on the page that sets the new one.
  return to(type === 'recovery' ? '/update-password' : next)
}
