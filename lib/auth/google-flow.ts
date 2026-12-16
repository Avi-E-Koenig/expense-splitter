/**
 * Google sign-in and a guest saving their demo with Google (#18 part B).
 * Server-only helpers shared by the Google actions and /auth/callback.
 *
 * Before sending the browser to Google, the action records what the
 * round trip is for in an httpOnly cookie scoped to /auth/callback: a
 * sign-in, or a guest's link (with the guest's id), plus the PKCE flow id
 * supabase-js gave it. The record is sealed with an HMAC keyed by that
 * flow's code verifier (its cookie value), so it needs no new secret and
 * is bound to the PKCE transaction: a record edited in the browser, or
 * one from another flow, doesn't open, and the callback then refuses
 * without exchanging anything. The callback exchanges the code with that
 * flow id only, reads the record once and always clears it. Supabase's
 * redirect_to stays exactly the callback URL, so the allow-list never has
 * to match a query string.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { isUuid } from '@/lib/uuid'
import { safeNext } from './redirect'

export const GOOGLE_FLOW_COOKIE = 'es-google-flow'
export const GOOGLE_FLOW_PATH = '/auth/callback'
/** Long enough to pick an account at Google, short enough to go stale. */
export const GOOGLE_FLOW_MAX_AGE = 10 * 60

export type GoogleFlow =
  | { mode: 'sign-in'; next: string; flow: string }
  | { mode: 'link'; guest: string; next: string; flow: string }

const MAX_LENGTH = 2400
/** supabase-js's PKCE flow ids (auth-js PKCE_FLOW_ID_PATTERN). */
const FLOW_ID = /^[a-zA-Z0-9_-]{8,64}$/
const MAC = /^[0-9a-f]{64}$/

export const isFlowId = (v: unknown): v is string =>
  typeof v === 'string' && FLOW_ID.test(v)

/** The cookie that holds a flow's code verifier: <storage key>-flow-<id>-code-verifier. */
export function verifierCookieOf(
  cookies: { name: string; value: string }[],
  flowId: string,
): string | null {
  const suffix = `-flow-${flowId}-code-verifier`
  const found = cookies.filter(
    (c) => c.name.startsWith('sb-') && c.name.endsWith(suffix),
  )
  return found.length === 1 && found[0].value ? found[0].value : null
}

const macOf = (flow: GoogleFlow, verifier: string) =>
  createHmac('sha256', verifier)
    .update(
      JSON.stringify([
        flow.mode,
        flow.mode === 'link' ? flow.guest : '',
        flow.next,
        flow.flow,
      ]),
    )
    .digest('hex')

/** The cookie value: the record and its MAC under the flow's verifier. */
export const sealGoogleFlow = (flow: GoogleFlow, verifier: string) =>
  JSON.stringify({ ...flow, mac: macOf(flow, verifier) })

/**
 * The record the cookie holds, if it opens: strict JSON with only the
 * expected keys, a guest that is a user id, a flow id whose verifier
 * cookie is present, and a MAC that matches under that verifier. Anything
 * else is null. `next` is made safe again: it came back from the browser.
 */
export function openGoogleFlow(
  raw: string | undefined,
  cookies: { name: string; value: string }[],
): GoogleFlow | null {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_LENGTH) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return null
  const v = value as Record<string, unknown>
  const keys = Object.keys(v).sort().join(',')
  if (typeof v.next !== 'string' || !isFlowId(v.flow)) return null
  if (typeof v.mac !== 'string' || !MAC.test(v.mac)) return null
  let flow: GoogleFlow
  if (v.mode === 'sign-in' && keys === 'flow,mac,mode,next') {
    flow = { mode: 'sign-in', next: v.next, flow: v.flow }
  } else if (
    v.mode === 'link' &&
    keys === 'flow,guest,mac,mode,next' &&
    isUuid(v.guest)
  ) {
    flow = { mode: 'link', guest: v.guest, next: v.next, flow: v.flow }
  } else {
    return null
  }
  const verifier = verifierCookieOf(cookies, flow.flow)
  if (!verifier) return null
  const expected = Buffer.from(macOf(flow, verifier), 'hex')
  if (!timingSafeEqual(expected, Buffer.from(v.mac, 'hex'))) return null
  return { ...flow, next: safeNext(flow.next) }
}

/**
 * Why a Google round trip ended without a code, as the page's `?google=`
 * value. Auth puts error, error_code and error_description in the query
 * (supabase/auth internal/api/external.go, redirectErrors). Only the code
 * is read, and only when it appears once; the description is never shown.
 * - taken: identity_already_exists (that Google account is linked to
 *   another user; a link only).
 * - email: email_exists (the Google address belongs to another account,
 *   D3; a link only).
 * - failed: anything else, a cancel at Google included. Nothing changed.
 */
export type GoogleOutcome = 'taken' | 'email' | 'failed'

export function googleErrorOutcome(params: URLSearchParams): GoogleOutcome {
  const codes = params.getAll('error_code')
  if (codes.length !== 1) return 'failed'
  if (codes[0] === 'identity_already_exists') return 'taken'
  if (codes[0] === 'email_exists') return 'email'
  return 'failed'
}

export const GOOGLE_OUTCOMES: readonly GoogleOutcome[] = [
  'taken',
  'email',
  'failed',
]

/** A page's `?google=` value, or null when absent or unknown. */
export function googleOutcomeOf(raw: unknown): GoogleOutcome | null {
  return typeof raw === 'string' &&
    (GOOGLE_OUTCOMES as readonly string[]).includes(raw)
    ? (raw as GoogleOutcome)
    : null
}

/** The page a finished (or failed) round trip returns to. */
export const googleReturnPath = (mode: GoogleFlow['mode']) =>
  mode === 'link' ? '/sign-up' : '/sign-in'

/**
 * The URL a Google action may send the browser to. A sign-in goes to our
 * Supabase project's /authorize; a link goes straight to Google (Auth
 * answers /user/identities/authorize with the provider's URL).
 */
export function isGoogleStartUrl(
  raw: unknown,
  mode: GoogleFlow['mode'],
  supabaseUrl: string,
): raw is string {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return false
  const url = new URL(raw)
  if (mode === 'link') {
    return url.protocol === 'https:' && url.host === 'accounts.google.com'
  }
  const base = new URL(supabaseUrl)
  return url.origin === base.origin && url.pathname === '/auth/v1/authorize'
}

/**
 * What the page says after a round trip that didn't sign anyone in.
 * `guest`: the page is a guest's (a link); else a sign-in. Plain about an
 * address having an account only to a guest (D1, D3).
 */
export function googleMessage(outcome: GoogleOutcome, guest: boolean) {
  if (!guest) {
    return outcome === 'failed'
      ? 'Google sign-in didn’t finish. Nothing changed.'
      : 'Google sign-in didn’t finish. If you have an account with this email, sign in with your password.'
  }
  if (outcome === 'taken')
    return 'That Google account already has an account here, so it can’t save this demo. Nothing changed: you’re still a guest. To use that account, sign in with Google instead; signing in leaves this demo.'
  if (outcome === 'email')
    return 'That Google account’s email already has an account here, and accounts are never merged. Nothing changed: you’re still a guest. To use that account, sign in to it instead; signing in leaves this demo.'
  return 'Saving with Google didn’t finish. Nothing changed: you’re still a guest.'
}
