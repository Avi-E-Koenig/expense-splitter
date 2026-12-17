/**
 * The email PKCE flow record (#133). Server-only.
 *
 * An email flow (sign-up, a reset, a guest's email save) leaves its
 * verifier in the fixed <key>-code-verifier cookie, which the callback's
 * generic ?code= exchange reads. @supabase/ssr's cookies aren't httpOnly,
 * so whoever can write this browser's cookies could put another flow's
 * verifier there, a Google one included, and have a Google code exchanged
 * without the Google checks. So the action that starts an email flow also
 * sets es-email-flow: httpOnly, scoped to /auth/callback, holding an
 * expiry and an HMAC under AUTH_FLOW_SECRET over the fixed cookie's name
 * and a hash of its value. The generic path exchanges only when the
 * record opens against the fixed cookie it would spend.
 *
 * One record per browser, like the fixed key itself: a newer email flow
 * replaces both, and an older flow's code could no longer be exchanged
 * anyway (the fixed key holds the newer verifier).
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { FIXED_VERIFIER } from './google-flow'

export const EMAIL_FLOW_COOKIE = 'es-email-flow'
export const EMAIL_FLOW_PATH = '/auth/callback'
/**
 * As long as an email link can live: Auth caps a link's lifetime
 * (mailer OTP expiry) at 24 hours. A record that outlived its link opens
 * a verifier whose code is dead anyway.
 */
export const EMAIL_FLOW_MAX_AGE = 24 * 60 * 60

const MAX_LENGTH = 200
const MAC = /^[0-9a-f]{64}$/

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')

const macOf = (name: string, exp: number, verifier: string, secret: string) =>
  createHmac('sha256', secret)
    .update(JSON.stringify(['es-email-flow/v1', name, exp, sha256(verifier)]))
    .digest('hex')

/**
 * The fixed verifier cookie as { name, value }: exactly one, unchunked and
 * not empty (a verifier is far below @supabase/ssr's chunk size), else
 * null. Chunks or two storage keys are nothing an email flow writes.
 */
export function fixedVerifierOf(
  cookies: { name: string; value: string }[],
): { name: string; value: string } | null {
  const found = cookies.filter((c) => FIXED_VERIFIER.test(c.name))
  if (found.length !== 1 || /\.\d+$/.test(found[0].name) || !found[0].value)
    return null
  return { name: found[0].name, value: found[0].value }
}

/** The cookie value: an expiry (unix seconds) and its MAC. */
export function sealEmailFlow(
  verifier: { name: string; value: string },
  secret: string,
  now = Date.now(),
) {
  const exp = Math.floor(now / 1000) + EMAIL_FLOW_MAX_AGE
  return JSON.stringify({
    exp,
    mac: macOf(verifier.name, exp, verifier.value, secret),
  })
}

/**
 * Whether the record opens against the fixed verifier the browser holds
 * now: strict JSON with only exp and mac, not expired, and a MAC that
 * matches under the secret. No secret, no record or no single fixed
 * verifier: false.
 */
export function openEmailFlow(
  raw: string | undefined,
  cookies: { name: string; value: string }[],
  secret: string | null,
  now = Date.now(),
): boolean {
  if (!secret) return false
  if (typeof raw !== 'string' || !raw || raw.length > MAX_LENGTH) return false
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return false
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const v = value as Record<string, unknown>
  if (Object.keys(v).sort().join(',') !== 'exp,mac') return false
  if (typeof v.mac !== 'string' || !MAC.test(v.mac)) return false
  const exp = v.exp
  const nowSeconds = Math.floor(now / 1000)
  if (
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    exp < nowSeconds ||
    exp > nowSeconds + EMAIL_FLOW_MAX_AGE
  )
    return false
  const verifier = fixedVerifierOf(cookies)
  if (!verifier) return false
  const expected = Buffer.from(
    macOf(verifier.name, exp, verifier.value, secret),
    'hex',
  )
  return timingSafeEqual(expected, Buffer.from(v.mac, 'hex'))
}
