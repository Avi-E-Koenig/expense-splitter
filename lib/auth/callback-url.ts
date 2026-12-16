import { headers } from 'next/headers'
import { siteOrigin } from './redirect'

/**
 * /auth/callback on this site, for Auth's redirect_to: email links with
 * Supabase's default templates (/auth/v1/verify?…&redirect_to=…) and the
 * Google round trip. The canonical origin in production, the request's
 * elsewhere (as siteOrigin). Server only: reads the request's headers.
 */
export async function callbackUrl() {
  const h = await headers()
  const proto = h.get('x-forwarded-proto') ?? 'http'
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost'
  const origin = siteOrigin(new URL(`${proto}://${host}`), process.env)
  return `${origin}/auth/callback`
}
