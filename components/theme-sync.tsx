'use client'

import { useEffect } from 'react'
import { savePreferencesAction } from '@/app/settings/actions'
import type { ThemePreference } from '@/lib/preferences/contract'
import {
  applyThemePreference,
  registerThemeSaver,
  savedTheme,
} from '@/lib/theme'

const SYNCED_KEY = 'theme-synced'

/**
 * The theme preference (#27) on a signed-in page:
 * - Once per browser session, the profile's theme is applied on this
 *   device if it differs (a new device, or a change made elsewhere). A
 *   new device shows its own default for a moment first: the inline
 *   script only knows localStorage.
 * - While mounted, the header's toggle saves its choice to the profile
 *   too, so the next device (or session) gets it.
 * Rendered only where the profile could be read (`theme` is null
 * otherwise): before the migration it does nothing.
 */
export function ThemeSync({ theme }: { theme: ThemePreference | null }) {
  useEffect(() => {
    if (theme === null) return
    let synced = false
    try {
      synced = sessionStorage.getItem(SYNCED_KEY) === '1'
      sessionStorage.setItem(SYNCED_KEY, '1')
    } catch {
      // No storage: sync on every load instead.
    }
    if (!synced && savedTheme() !== theme) applyThemePreference(theme)
    return registerThemeSaver((t) => {
      void savePreferencesAction({
        p_default_currency: null,
        p_number_format: null,
        p_theme: t,
      }).catch(() => {
        // Best effort: the choice is already saved on this device.
      })
    })
  }, [theme])
  return null
}
