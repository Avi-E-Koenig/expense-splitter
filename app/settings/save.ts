/**
 * Saving preferences (#27): what a set_preferences answer means. Pure, so
 * it is unit-tested apart from the server action.
 */
import { unansweredStatus } from '@/lib/auth/unanswered'
import { isCurrencyCode } from '@/lib/money/currencies'
import {
  parseStoredPreferences,
  NUMBER_FORMATS,
  PREFERENCE_ERRORS,
  THEMES,
  type Preferences,
} from '@/lib/preferences/contract'

export type SaveOutcome =
  | { status: 'saved'; preferences: Preferences }
  | { status: 'rejected'; code: string; message: string }
  /** No answer, or one that can't be trusted: try again. */
  | { status: 'unknown' }

const MESSAGES: Record<string, string> = {
  NOT_AUTHENTICATED: 'Your session has ended. Sign in again to save.',
  UNSUPPORTED_CURRENCY: "That currency isn't supported.",
  NUMBER_FORMAT_INVALID: "That number format isn't one of the choices.",
  THEME_INVALID: "That theme isn't one of the choices.",
  UNAVAILABLE: "Settings can't be saved yet. Try again later.",
  SESSION_CHANGED:
    "You're signed in as someone else now. Reload the page to see their settings.",
  BAD_REQUEST: "That change couldn't be saved. Reload and try again.",
}

export function rejected(code: string): SaveOutcome {
  return {
    status: 'rejected',
    code,
    message: MESSAGES[code] ?? MESSAGES.BAD_REQUEST!,
  }
}

const nullOr = (list: readonly string[], v: unknown) =>
  v === null || (typeof v === 'string' && list.includes(v))

/**
 * The arguments, from the network, whatever the TS types say: null when
 * they can be sent, otherwise the refusal. A bad value gets its field's
 * own code (the same set_preferences raises), so the form can point at
 * that control; a malformed call is BAD_REQUEST.
 */
export function argsRefusal(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'BAD_REQUEST'
  const a = v as Record<string, unknown>
  const keys = Object.keys(a).sort().join()
  if (keys !== 'p_default_currency,p_number_format,p_theme') {
    return 'BAD_REQUEST'
  }
  const currency = a.p_default_currency
  if (!(currency === null || currency === '' || isCurrencyCode(currency))) {
    return 'UNSUPPORTED_CURRENCY'
  }
  if (!nullOr(NUMBER_FORMATS, a.p_number_format)) {
    return 'NUMBER_FORMAT_INVALID'
  }
  if (!nullOr(THEMES, a.p_theme)) return 'THEME_INVALID'
  // Nothing to change is a caller's mistake, not a save.
  if (currency === null && a.p_number_format === null && a.p_theme === null) {
    return 'BAD_REQUEST'
  }
  return null
}

/** set_preferences' answer → an outcome. */
export function saveOutcome(
  data: unknown,
  error: { code?: string; message?: string } | null,
  status: number,
): SaveOutcome {
  if (status === 0 || unansweredStatus(status)) return { status: 'unknown' }
  if (error) {
    // The function isn't there yet (before the migration).
    if (error.code === 'PGRST202') return rejected('UNAVAILABLE')
    const code = error.message ?? ''
    return (PREFERENCE_ERRORS as readonly string[]).includes(code)
      ? rejected(code)
      : { status: 'unknown' }
  }
  // Only a row that really is one confirms the save.
  const preferences = parseStoredPreferences(data)
  return preferences ? { status: 'saved', preferences } : { status: 'unknown' }
}
