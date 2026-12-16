'use client'

import { useEffect } from 'react'
import { savePreferencesAction } from '@/app/settings/actions'
import type { ThemePreference } from '@/lib/preferences/contract'
import {
  applyThemePreference,
  registerThemeSaver,
  savedTheme,
} from '@/lib/theme'

/**
 * The account whose theme this tab last synced. One value, not a marker
 * per account: switching A → B → A syncs again each time.
 */
export const SYNCED_ACCOUNT_KEY = 'theme-synced-account'

/**
 * The theme preference (#27) on a signed-in page whose profile could be
 * read:
 * - Once per browser session, and again whenever the signed-in account
 *   changes, a theme the account has saved is applied on this device if
 *   it differs (a new device, or a change made elsewhere). With nothing saved yet (no row), the device's own
 *   choice stands. A new device shows its own default for a moment
 *   first: the inline script only knows localStorage.
 * - While mounted, the header's toggle saves its choice to this account's
 *   profile; the action refuses it if the session is someone else's now.
 */
export function ThemeSync({
  userId,
  theme,
}: {
  userId: string
  /** The theme the account saved, or null when it saved none. */
  theme: ThemePreference | null
}) {
  useEffect(() => {
    let synced = false
    try {
      synced = sessionStorage.getItem(SYNCED_ACCOUNT_KEY) === userId
      sessionStorage.setItem(SYNCED_ACCOUNT_KEY, userId)
    } catch {
      // No storage: sync on every load instead.
    }
    if (!synced && theme !== null && savedTheme() !== theme) {
      applyThemePreference(theme)
    }
    return registerThemeSaver((t) => {
      void savePreferencesAction(userId, {
        p_default_currency: null,
        p_number_format: null,
        p_theme: t,
      }).catch(() => {
        // Best effort: the choice is already saved on this device.
      })
    })
  }, [userId, theme])
  return null
}
