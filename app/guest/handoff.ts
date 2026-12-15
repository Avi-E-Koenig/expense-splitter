import { type CookieOptions, createServerClient } from '@supabase/ssr'
import {
  type SupabaseClient,
  type User,
  isAuthApiError,
  isAuthSessionMissingError,
} from '@supabase/supabase-js'
import { supabasePublicConfig } from '@/lib/deploy-env'
import { serverCookieOptions } from '@/lib/supabase/cookie-options'
import { isUuid } from '@/lib/uuid'

// Server-side helpers for the guest action. Imported only by actions.ts.

export type PendingCookie = {
  name: string
  value: string
  options: CookieOptions
}

/**
 * A Supabase client for tokens the browser just got, detached from the
 * request: its cookie writes collect in `cookies` instead of reaching the
 * response, so nothing replaces the page's session until the caller
 * copies them over.
 */
export function detachedClient() {
  const { url, key } = supabasePublicConfig(process.env)
  const jar = new Map<string, PendingCookie>()
  const supabase = createServerClient(url, key, {
    // The same options as the app's own clients (Secure on Vercel), so
    // the cookies set from here match the ones they replace.
    cookieOptions: serverCookieOptions(process.env),
    cookies: {
      getAll: () =>
        [...jar.values()].map(({ name, value }) => ({ name, value })),
      setAll(toSet) {
        for (const c of toSet) jar.set(c.name, c)
      },
    },
  })
  return { supabase, cookies: () => [...jar.values()] }
}

/**
 * Who the session really is, asked of Auth (getUser), not read from the
 * JWT: a guest who converted to an account may still hold a token that
 * says is_anonymous. null when there is no usable session (none, or Auth
 * rejected it); "unavailable" when Auth couldn't be asked.
 */
export async function sessionUser(
  supabase: SupabaseClient,
): Promise<User | null | 'unavailable'> {
  const { data, error } = await supabase.auth.getUser()
  if (!error) return data.user
  if (isAuthSessionMissingError(error)) return null
  if (isAuthApiError(error) && [401, 403].includes(error.status ?? 0)) {
    return null
  }
  return 'unavailable'
}

/**
 * seed_guest() for the client's user: the first group's id, or null when
 * the call failed or returned something other than group rows.
 */
export async function seedFirstGroup(supabase: SupabaseClient) {
  const { data, error } = await supabase.rpc('seed_guest')
  if (error || !Array.isArray(data)) return null
  const first: unknown = data[0]?.group_id
  return isUuid(first) ? first : null
}
