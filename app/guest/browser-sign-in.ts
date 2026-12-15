import { createClient } from '@supabase/supabase-js'
import { browserSupabaseConfig } from '@/lib/deploy-env'
import type { GuestError } from './state'

export type GuestTokens = { accessToken: string; refreshToken: string }

/**
 * Anonymous sign-in from the visitor's browser, so Supabase Auth's
 * per-IP limit counts the visitor's address, not our server's (a server
 * action's requests all leave from Vercel's IPs).
 *
 * The client keeps its session in memory only: no cookie, no storage, no
 * refresh timer. Nothing changes for the page's real session; the tokens
 * go to the server action, which verifies them and swaps them in only
 * after the seed succeeded. The client is local to this call and dropped
 * when it returns.
 */
export async function signInGuestInBrowser(
  captchaToken: string,
): Promise<GuestTokens | { error: GuestError }> {
  // Literal reads: Next inlines NEXT_PUBLIC_* values at build time.
  const { url, key } = browserSupabaseConfig({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  })
  const client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  try {
    const { data, error } = await client.auth.signInAnonymously({
      options: { captchaToken },
    })
    if (error || !data.session) return { error: signInError(error) }
    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
    }
  } catch {
    return { error: 'failed' }
  }
}

/** An Auth sign-in error as the form's message code. */
export function signInError(
  error: { code?: string; status?: number } | null,
): GuestError {
  if (error?.code === 'captcha_failed') return 'captcha'
  if (error?.code === 'over_request_rate_limit' || error?.status === 429) {
    return 'rate_limited'
  }
  return 'failed'
}
