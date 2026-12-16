/**
 * Google sign-in and a guest saving their demo with Google (#18 part B).
 * Pure helpers shared by the Google actions and /auth/callback.
 *
 * Before sending the browser to Google, the action records what the
 * round trip is for in an httpOnly cookie scoped to /auth/callback: a
 * sign-in, or a guest's link (with the guest's id). The callback reads it
 * once, always clears it, and for a link accepts only a session for that
 * same guest, no longer anonymous. Supabase's redirect_to stays exactly
 * the callback URL, so the allow-list never has to match a query string.
 */
import { isUuid } from '@/lib/uuid'
import { safeNext } from './redirect'

export const GOOGLE_FLOW_COOKIE = 'es-google-flow'
export const GOOGLE_FLOW_PATH = '/auth/callback'
/** Long enough to pick an account at Google, short enough to go stale. */
export const GOOGLE_FLOW_MAX_AGE = 10 * 60

export type GoogleFlow =
  | { mode: 'sign-in'; next: string }
  | { mode: 'link'; guest: string; next: string }

const MAX_LENGTH = 2400

export const encodeGoogleFlow = (flow: GoogleFlow) => JSON.stringify(flow)

/**
 * The flow the cookie names, or null for anything else: not JSON, an
 * unknown mode, extra keys, a guest that isn't a user id. `next` is made
 * safe again: the cookie came back from the browser.
 */
export function parseGoogleFlow(raw: string | undefined): GoogleFlow | null {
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
  if (typeof v.next !== 'string') return null
  const next = safeNext(v.next)
  if (v.mode === 'sign-in' && keys === 'mode,next') {
    return { mode: 'sign-in', next }
  }
  if (v.mode === 'link' && keys === 'guest,mode,next' && isUuid(v.guest)) {
    return { mode: 'link', guest: v.guest, next }
  }
  return null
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
