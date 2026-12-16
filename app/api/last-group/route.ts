import { NextResponse } from 'next/server'
import { LAST_GROUP_COOKIE, LAST_GROUP_MAX_AGE } from '@/lib/auth/last-group'
import { serverCookieOptions } from '@/lib/supabase/cookie-options'
import { isUuid } from '@/lib/uuid'

const noStore = { 'Cache-Control': 'no-store' }

/**
 * Remembers a group as this device's last-visited one (#51). It checks the
 * id's shape only: membership is checked when the cookie is used
 * (lastGroupPath). JSON only, so a cross-site form can't post here.
 */
export async function POST(request: Request) {
  const type = request.headers.get('content-type') ?? ''
  if (!/^application\/json\b/i.test(type)) {
    return new NextResponse(null, { status: 415, headers: noStore })
  }
  let groupId: unknown
  try {
    groupId = ((await request.json()) as { groupId?: unknown })?.groupId
  } catch {
    groupId = undefined
  }
  if (!isUuid(groupId)) {
    return new NextResponse(null, { status: 400, headers: noStore })
  }
  const response = new NextResponse(null, { status: 204, headers: noStore })
  response.cookies.set(LAST_GROUP_COOKIE, groupId, {
    ...serverCookieOptions(process.env),
    httpOnly: true,
    maxAge: LAST_GROUP_MAX_AGE,
  })
  return response
}
