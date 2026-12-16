'use client'

import { useEffect } from 'react'
import { savePreferencesAction } from '@/app/settings/actions'
import type { ThemePreference } from '@/lib/preferences/contract'
import {
  applyThemePreference,
  registerThemeSaver,
  savedTheme,
} from '@/lib/theme'

/** Toggle saves this tab has sent and not yet heard back from. */
let pendingWrites = 0

/**
 * The theme preference (#27) on a signed-in page whose profile could be
 * read:
 * - Every fresh read of the profile is reconciled with this device: a
 *   theme the account saved is applied here if it differs (a new device,
 *   a change made on another device, or another account signing in).
 *   The one exception is a toggle this tab is still saving: an older
 *   read must not undo it. With nothing saved yet (no row), the device's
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
    if (theme !== null && pendingWrites === 0 && savedTheme() !== theme) {
      applyThemePreference(theme)
    }
    return registerThemeSaver((t) => {
      pendingWrites += 1
      void savePreferencesAction(userId, {
        p_default_currency: null,
        p_number_format: null,
        p_theme: t,
      })
        .catch(() => {
          // Best effort: the choice is already saved on this device.
        })
        .finally(() => {
          pendingWrites -= 1
        })
    })
  }, [userId, theme])
  return null
}
