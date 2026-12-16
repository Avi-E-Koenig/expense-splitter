/**
 * Reading the signed-in user's preferences (#27) on the server, once per
 * request. Server-only. Until the profiles migration lands (L1's slot,
 * docs/preferences.md) the table doesn't exist: that reads as
 * "unavailable" and every page keeps the defaults.
 */
import 'server-only'
import { headers } from 'next/headers'
import { cache } from 'react'
import { currentUserId } from '@/lib/dashboard/queries'
import { createReadOnlyClient } from '@/lib/supabase/server'
import { DEFAULT_PREFERENCES, resolveLocale } from './contract'
import { preferencesOfRead, type PreferencesRead } from './read'

export type { PreferencesRead } from './read'

export const loadPreferences = cache(async (): Promise<PreferencesRead> => {
  const userId = await currentUserId()
  if (!userId) return { status: 'error', preferences: DEFAULT_PREFERENCES }
  try {
    const { data, error } = await (
      await createReadOnlyClient()
    )
      .from('profiles')
      .select('default_currency, number_format, theme')
      .eq('user_id', userId)
      .maybeSingle()
    return preferencesOfRead(data, error)
  } catch {
    return { status: 'error', preferences: DEFAULT_PREFERENCES }
  }
})

/**
 * The locale this request's amounts format with: the number format the
 * user chose, or for Auto the request's Accept-Language. Only for pages
 * that are already dynamic: reading headers makes a page dynamic, and
 * static pages stay en-US.
 */
export const pageLocale = cache(async (): Promise<string> => {
  const [{ preferences }, h] = await Promise.all([loadPreferences(), headers()])
  return resolveLocale(preferences.numberFormat, h.get('accept-language'))
})
