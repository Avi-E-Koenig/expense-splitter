'use client'

import { useEffect } from 'react'
import { savePreferencesAction } from '@/app/settings/actions'
import type { ThemePreference } from '@/lib/preferences/contract'
import {
  applyThemePreference,
  registerThemeSaver,
  savedTheme,
} from '@/lib/theme'
import {
  beginThemeWrite,
  endThemeWrite,
  reconcileWhenIdle,
} from '@/lib/theme-writes'

/**
 * The theme preference (#27) on a signed-in page whose profile could be
 * read:
 * - Every fresh read of the profile is reconciled with this device: a
 *   theme the account saved is applied here if it differs (a new device,
 *   a change made on another device, or another account signing in).
 *   While this account has a theme write in flight, the read waits for
 *   it (lib/theme-writes.ts): an older read must not undo it. With nothing saved yet (no row), the device's
 *   own choice stands. A new device shows its own default for a moment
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
    const cancel =
      theme === null
        ? () => {}
        : reconcileWhenIdle(userId, () => {
            if (savedTheme() !== theme) applyThemePreference(theme)
          })
    const unregister = registerThemeSaver((t) => {
      beginThemeWrite(userId)
      let saved = false
      void savePreferencesAction(userId, {
        p_default_currency: null,
        p_number_format: null,
        p_theme: t,
      })
        .then((outcome) => {
          saved = outcome.status === 'saved'
        })
        .catch(() => {
          // Best effort: the choice is already saved on this device.
        })
        .finally(() => endThemeWrite(userId, saved))
    })
    return () => {
      cancel()
      unregister()
    }
  }, [userId, theme])
  return null
}
