import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { supabasePublicConfig } from '@/lib/deploy-env'

/**
 * Supabase client for Server Components, Server Actions and Route
 * Handlers, acting as the signed-in user (publishable key, RLS applies).
 * Create one per request: it reads that request's cookies.
 */
export async function createClient() {
  const { url, key } = supabasePublicConfig(process.env)
  const cookieStore = await cookies()
  return createServerClient(url, key, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(toSet) {
        try {
          for (const { name, value, options } of toSet) {
            cookieStore.set(name, value, options)
          }
        } catch {
          // Server Components can't set cookies. Safe to ignore: the proxy
          // refreshes the session and writes the cookies on every request.
        }
      },
    },
  })
}
