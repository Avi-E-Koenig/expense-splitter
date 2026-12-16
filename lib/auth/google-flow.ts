/**
 * Google sign-in and a guest saving their demo with Google (#18 part B).
 * Server-only helpers shared by the Google actions and /auth/callback.
 *
 * Before sending the browser to Google, the action records what the
 * round trip is for in an httpOnly cookie scoped to /auth/callback: a
 * sign-in, or a guest's link (with the guest's id), the PKCE flow id
 * supabase-js gave it, and an expiry. The record is signed with an HMAC
 * under AUTH_FLOW_SECRET, a server-only secret: the browser holds both the
 * record and the PKCE verifier (@supabase/ssr cookies aren't httpOnly), so
 * nothing it holds may be the key. The MAC also covers a hash of the
 * flow's verifier cookie, so a substituted verifier fails too. A record
 * that doesn't open is refused without any exchange. The callback
 * exchanges the code with the record's flow id only. Supabase's
 * redirect_to stays exactly the callback URL, so the allow-list never has
 * to match a query string.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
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

/**
 * The flow's verifier cookie, <storage key>-flow-<id>-code-verifier, as
 * { name, value }, or null when absent, empty or ambiguous.
 */
export function verifierCookieOf(
  cookies: { name: string; value: string }[],
  flowId: string,
): { name: string; value: string } | null {
  const suffix = `-flow-${flowId}-code-verifier`
  const found = cookies.filter(
    (c) => c.name.startsWith('sb-') && c.name.endsWith(suffix),
  )
  return found.length === 1 && found[0].value
    ? { name: found[0].name, value: found[0].value }
    : null
}

/**
 * The fixed verifier cookie (and its chunks): the key supabase-js mirrors
 * the latest flow into, and the one an exchange without a flow id reads.
 */
export const FIXED_VERIFIER = /^sb-.+-auth-token-code-verifier(\.\d+)?$/

/**
 * Every PKCE cookie supabase-js writes when a flow starts: the fixed
 * verifier, the flow's slot and the pending-flow index (and chunks).
 */
export const PKCE_COOKIE =
  /^sb-.+-auth-token(-flow-[^.]+|-flows)?-code-verifier(\.\d+)?$/

const storageKeyOf = (slotName: string, flowId: string) =>
  slotName.slice(0, -`-flow-${flowId}-code-verifier`.length)

/** The fixed verifier key supabase-js mirrors the latest flow into. */
export const legacyVerifierName = (slotName: string, flowId: string) =>
  `${storageKeyOf(slotName, flowId)}-code-verifier`

/** @supabase/ssr's cookie value: `base64-` + base64url(JSON), or JSON. */
const decodeStored = (raw: string): unknown => {
  try {
    return JSON.parse(
      raw.startsWith('base64-')
        ? Buffer.from(raw.slice('base64-'.length), 'base64url').toString('utf8')
        : raw,
    )
  } catch {
    return null
  }
}
const encodeStored = (value: unknown) =>
  `base64-${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`

/**
 * The pending-flow index (`<key>-flows-code-verifier`) once `flowId` is
 * spent, as supabase-js's removePKCEVerifier writes it: the other ids kept
 * in order, the cookie removed (value null) when none remain, and null
 * when the index didn't list the flow (nothing to write).
 */
export function flowIndexWithout(
  cookies: { name: string; value: string }[],
  slotName: string,
  flowId: string,
): { name: string; value: string | null } | null {
  const name = `${storageKeyOf(slotName, flowId)}-flows-code-verifier`
  const raw = cookies.find((c) => c.name === name)?.value
  if (raw === undefined) return null
  const stored = decodeStored(raw)
  const index = Array.isArray(stored) ? stored.filter(isFlowId) : []
  const remaining = index.filter((id) => id !== flowId)
  if (remaining.length === index.length) return null
  return { name, value: remaining.length ? encodeStored(remaining) : null }
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')

const macOf = (
  flow: GoogleFlow,
  exp: number,
  verifier: string,
  secret: string,
) =>
  createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'es-google-flow/v1',
        flow.mode,
        flow.mode === 'link' ? flow.guest : '',
        flow.next,
        flow.flow,
        exp,
        sha256(verifier),
      ]),
    )
    .digest('hex')

/**
 * The cookie value: the record, its expiry (unix seconds) and its MAC
 * under the server secret, covering the flow's verifier too.
 */
export function sealGoogleFlow(
  flow: GoogleFlow,
  verifier: string,
  secret: string,
  now = Date.now(),
) {
  const exp = Math.floor(now / 1000) + GOOGLE_FLOW_MAX_AGE
  return JSON.stringify({
    ...flow,
    exp,
    mac: macOf(flow, exp, verifier, secret),
  })
}

/**
 * The record the cookie holds, if it opens: strict JSON with only the
 * expected keys, a guest that is a user id, not expired, the flow's
 * verifier cookie present, and a MAC that matches under the secret. Else
 * null. `next` is made safe again: it came back from the browser.
 */
export function openGoogleFlow(
  raw: string | undefined,
  cookies: { name: string; value: string }[],
  secret: string | null,
  now = Date.now(),
): GoogleFlow | null {
  if (!secret) return null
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
  const exp = v.exp
  const nowSeconds = Math.floor(now / 1000)
  if (
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    exp < nowSeconds ||
    exp > nowSeconds + GOOGLE_FLOW_MAX_AGE
  )
    return null
  let flow: GoogleFlow
  if (v.mode === 'sign-in' && keys === 'exp,flow,mac,mode,next') {
    flow = { mode: 'sign-in', next: v.next, flow: v.flow }
  } else if (
    v.mode === 'link' &&
    keys === 'exp,flow,guest,mac,mode,next' &&
    isUuid(v.guest)
  ) {
    flow = { mode: 'link', guest: v.guest, next: v.next, flow: v.flow }
  } else {
    return null
  }
  const verifier = verifierCookieOf(cookies, flow.flow)
  if (!verifier) return null
  const expected = Buffer.from(macOf(flow, exp, verifier.value, secret), 'hex')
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
 * - unfinished: not from Auth's query. Set by the callback when a link's
 *   exchange succeeded (Auth has converted the account) but the session
 *   couldn't be confirmed; the guest is told to sign in with Google.
 */
export type GoogleOutcome = 'taken' | 'email' | 'failed' | 'unfinished'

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
  'unfinished',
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
  // Either page: the save may have gone through, so "nothing changed"
  // would be wrong.
  if (outcome === 'unfinished')
    return 'Saving your demo with Google may have worked, but we couldn’t finish signing you in. Sign in with Google to continue: if the save went through, your demo is in that account.'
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
