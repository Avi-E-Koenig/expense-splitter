import { type NextRequest, NextResponse } from 'next/server'
import { groupsHome } from '@/lib/auth/last-group'
import { siteOrigin } from '@/lib/auth/redirect'

/**
 * /groups, an account's home (#130): there is no list page, so it sends
 * the user on to a group (see groupsHome). The proxy already sent a
 * signed-out visitor to sign in. A Route Handler, not a page: a real
 * redirect before anything renders, instead of a streamed one.
 */
export async function GET(request: NextRequest) {
  const to = new URL(
    await groupsHome(),
    siteOrigin(request.nextUrl, process.env),
  )
  const response = NextResponse.redirect(to)
  // Depends on the session: never cached and served to someone else.
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
