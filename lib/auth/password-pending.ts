/**
 * A guest who saved their demo as an account (#18) must set a password
 * before using it (D6): there is no magic-link sign-in, so without one the
 * only way back in would be "Forgot password".
 *
 * The convert action sets `user_metadata.password_pending` in the same
 * write as the email; saving a password clears it in the same write as the
 * password. The proxy sends such an account's page requests to
 * PASSWORD_PENDING_PATH.
 *
 * UX enforcement only, not a security boundary: user_metadata is writable
 * by the user, and clearing the flag only skips setting one's own password.
 */
export const PASSWORD_PENDING_PATH = '/update-password'

export const PASSWORD_PENDING_URL = `${PASSWORD_PENDING_PATH}?welcome=1`

type Claims = {
  is_anonymous?: unknown
  user_metadata?: unknown
} | null

/** An account (not a guest) that hasn't set its password yet. */
export function passwordPending(claims: Claims | undefined): boolean {
  if (!claims || claims.is_anonymous === true) return false
  const meta = claims.user_metadata
  return (
    typeof meta === 'object' &&
    meta !== null &&
    (meta as Record<string, unknown>).password_pending === true
  )
}

// Never gated: the password page itself (no redirect loop), email links
// (a reset link is a way out), the privacy page, and JSON APIs (they
// answer for themselves; a redirect would break their callers).
const OPEN_PATHS = [PASSWORD_PENDING_PATH, '/privacy']
const OPEN_PREFIXES = ['/auth/', '/api/']

/**
 * Whether the gate applies to this request. Only page loads (GET, HEAD):
 * a Server Action is a POST to the current page, and sign-out must work
 * from the password page.
 */
export function gatesPath(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false
  if (OPEN_PATHS.includes(path)) return false
  return !OPEN_PREFIXES.some((p) => path.startsWith(p))
}
