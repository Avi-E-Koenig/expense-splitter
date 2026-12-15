import { createBrowserClient } from '@supabase/ssr'
import { browserSupabaseConfig } from '@/lib/deploy-env'
import { browserCookieOptions } from './cookie-options'

/**
 * Supabase client for Client Components. Uses the publishable key only
 * (RLS applies). @supabase/ssr keeps one instance per page and stores the
 * session in cookies, so the server and the proxy see the same session.
 */
export function createClient() {
  // Browser only: cookie options read the page's protocol. On the server
  // use lib/supabase/server.
  if (typeof window === 'undefined') {
    throw new Error('createClient from lib/supabase/browser is browser-only')
  }
  // Each NEXT_PUBLIC_* read must be written out literally: Next inlines
  // those at build time, and the browser has no process.env object.
  const { url, key } = browserSupabaseConfig({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  })
  return createBrowserClient(url, key, {
    cookieOptions: browserCookieOptions(window.location.protocol),
  })
}
