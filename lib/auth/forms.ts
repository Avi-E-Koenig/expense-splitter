import { unansweredStatus } from './unanswered'

/**
 * The auth forms' checks and messages (#17), as pure functions: what a
 * Supabase Auth error means for the visitor. Supabase's own message text
 * is never shown. No answer may reveal whether an address has an account.
 */

/** The parts of an AuthError these functions read. */
export type AuthErrorLike = {
  name?: string
  code?: string
  status?: number
}

export type FieldErrors = Partial<Record<'email' | 'password' | 'code', string>>

/** A form's error: one message, field messages, or both. */
export type Failure = { message?: string; fields?: FieldErrors }

export const GENERIC_ERROR =
  'Something went wrong on our side. Try again in a moment.'
const CAPTCHA =
  'The human check expired or failed. Wait for it to finish, then try again.'
const TOO_MANY = 'Too many attempts. Wait a few minutes, then try again.'
const WEAK = 'Choose a stronger password: longer, and not a common one.'
const BAD_EMAIL = 'Enter an email address like name@example.com.'

export const INVALID_CREDENTIALS =
  'The email or password is wrong. Saved a guest demo but never set a password? Use “Forgot your password?” below.'

export const SIGN_UP_SENT =
  'Check your inbox for a link to confirm your email. No email after a few minutes? Check spam, or reset your password if you already have an account.'
export const RESET_SENT =
  'If an account exists for that email, we’ve sent it a link to reset the password. It may take a few minutes.'

/** Trimmed, and plausibly an address: Supabase does the real check. */
export function checkEmail(raw: string): { email: string } | { error: string } {
  const email = raw.trim()
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? { email }
    : { error: BAD_EMAIL }
}

/**
 * A new password's rules, or null. At least 8 characters, counted as code
 * points (an emoji is one, not two UTF-16 units), as Auth's own minimum
 * is set (config.jsonc, batch D). At most 72 bytes of UTF-8: bcrypt, which
 * Supabase hashes with, ignores the rest.
 */
export function checkNewPassword(password: string): string | null {
  if ([...password].length < 8) return 'Use at least 8 characters.'
  if (new TextEncoder().encode(password).length > 72) {
    return 'That password is too long: at most 72 bytes in UTF-8 (fewer characters if it has accents or emoji).'
  }
  return null
}

// No answer from Auth (network) or a server fault: not the visitor's doing.
const isOutage = (e: AuthErrorLike) =>
  e.name === 'AuthRetryableFetchError' || (e.status ?? 0) >= 500

/**
 * Worth retrying: Auth unreachable, failing or rate-limiting. Says nothing
 * about the session, so it must never authorise anyone, nor sign them out.
 */
export function isRetryable(e: AuthErrorLike) {
  return e.name === 'AuthRetryableFetchError' || unansweredStatus(e.status)
}

/**
 * The session itself is gone (missing, expired, revoked, a bad token), as
 * opposed to Auth being unreachable, failing or rate-limiting: only then
 * is there nothing to retry.
 */
export function isSessionGone(e: AuthErrorLike) {
  return (
    e.name === 'AuthSessionMissingError' ||
    e.status === 401 ||
    e.status === 403 ||
    SESSION_GONE.has(e.code ?? '')
  )
}
const SESSION_GONE = new Set([
  'session_not_found',
  'session_expired',
  'refresh_token_not_found',
  'bad_jwt',
  'user_not_found',
])

/** Sign-up: "sent" for a new address and an existing one alike. */
export function signUpOutcome(
  e: AuthErrorLike | null,
): { sent: true } | Failure {
  if (!e) return { sent: true }
  switch (e.code) {
    // An existing account (confirmed or not) must look like a new one.
    case 'user_already_exists':
    case 'email_exists':
    case 'over_email_send_rate_limit':
      return { sent: true }
    case 'weak_password':
      return { fields: { password: WEAK } }
    case 'validation_failed':
    case 'email_address_invalid':
      return { fields: { email: BAD_EMAIL } }
    case 'captcha_failed':
      return { message: CAPTCHA }
    case 'over_request_rate_limit':
      return { message: TOO_MANY }
    case 'signup_disabled':
      return { message: 'Sign-up is closed right now.' }
    default:
      return { message: GENERIC_ERROR }
  }
}

/** Sign-in: one message for a wrong password and an unknown address. */
export function signInOutcome(e: AuthErrorLike | null): { ok: true } | Failure {
  if (!e) return { ok: true }
  switch (e.code) {
    case 'invalid_credentials':
      // Also where a saved guest demo with no password yet ends up (#18).
      return { message: INVALID_CREDENTIALS }
    // Auth checks the password first, so this reveals nothing to someone
    // who doesn't know it.
    case 'email_not_confirmed':
      return {
        message:
          'Confirm your email first: open the link we sent you. Lost it? Reset your password, which confirms it too.',
      }
    case 'captcha_failed':
      return { message: CAPTCHA }
    case 'over_request_rate_limit':
      return { message: TOO_MANY }
    default:
      return { message: GENERIC_ERROR }
  }
}

/** Password reset request: "sent" unless the request never got through. */
export function resetOutcome(
  e: AuthErrorLike | null,
): { sent: true } | Failure {
  if (!e) return { sent: true }
  if (e.code === 'captcha_failed') return { message: CAPTCHA }
  if (e.code === 'over_request_rate_limit') return { message: TOO_MANY }
  if (isOutage(e)) return { message: GENERIC_ERROR }
  // Anything else (an unknown address, a per-address send limit) would
  // tell an account apart from none.
  return { sent: true }
}

/** Setting a new password (signed in, usually from a reset link). */
export function updatePasswordOutcome(
  e: AuthErrorLike | null,
): { ok: true } | Failure {
  if (!e) return { ok: true }
  if (e.name === 'AuthSessionMissingError') {
    return {
      message: 'Your session has ended. Ask for a new reset link.',
    }
  }
  switch (e.code) {
    // secure_password_change: a wrong or expired reauthentication code.
    case 'reauthentication_not_valid':
      return {
        fields: {
          code: 'That code is wrong or has expired. Check the newest email.',
        },
      }
    case 'same_password':
      return {
        fields: { password: 'Choose a password different from your old one.' },
      }
    case 'weak_password':
      return { fields: { password: WEAK } }
    case 'over_request_rate_limit':
      return { message: TOO_MANY }
    default:
      return { message: GENERIC_ERROR }
  }
}

/**
 * A guest asking to save their demo as an account (#18): updateUser({
 * email }) on the anonymous user. Unlike sign-up, an address that already
 * has an account is said plainly: the guest must sign in to it instead,
 * and nothing is merged (D1).
 */
export function guestSaveOutcome(
  e: AuthErrorLike | null,
): { sent: true } | Failure {
  if (!e) return { sent: true }
  if (isSessionGone(e)) {
    return {
      message:
        'Your guest session has ended, so there is no demo to save. Start a new one or sign in.',
    }
  }
  switch (e.code) {
    case 'email_exists':
    case 'user_already_exists':
      return {
        fields: {
          email:
            'That email already has an account. Sign in to it instead; your demo stays in this browser until you do.',
        },
      }
    case 'over_email_send_rate_limit':
      return {
        message:
          'We sent a link moments ago. Wait a minute before asking for another.',
      }
    case 'validation_failed':
    case 'email_address_invalid':
      return { fields: { email: BAD_EMAIL } }
    case 'over_request_rate_limit':
      return { message: TOO_MANY }
    default:
      return { message: GENERIC_ERROR }
  }
}
