import { type CookieOptions, createServerClient } from '@supabase/ssr'
import {
  AuthInvalidJwtError,
  type SupabaseClient,
  type User,
  createClient,
  isAuthApiError,
  isAuthSessionMissingError,
} from '@supabase/supabase-js'
import { supabasePublicConfig } from '@/lib/deploy-env'
import { serverCookieOptions } from '@/lib/supabase/cookie-options'
import { isUuid } from '@/lib/uuid'

// Server-side session helpers for /guest (its page and its action).

export type PendingCookie = {
  name: string
  value: string
  options: CookieOptions
}

/**
 * The session a request carries, decided by Auth. "unavailable" means
 * Auth couldn't be asked (network, 5xx): callers fail closed and never
 * read it as nobody.
 */
export type CurrentSession =
  | { kind: 'nobody' }
  | { kind: 'unavailable' }
  | { kind: 'user'; user: User; sessionId: string; accessToken: string }

// Auth error codes that say this session no longer exists or never
// verified. Anything else (429, 408, 5xx, network) only says Auth couldn't
// answer: the caller must fail closed.
const GONE_CODES: ReadonlySet<string> = new Set([
  'session_not_found',
  'session_expired',
  'refresh_token_not_found',
  'refresh_token_already_used',
  'bad_jwt',
  'user_not_found',
])

/**
 * An Auth error that means "this session is gone" (missing, revoked,
 * expired past refresh, a JWT that doesn't verify), as opposed to Auth
 * being unable to answer.
 */
export function sessionGone(error: unknown) {
  return (
    isAuthSessionMissingError(error) ||
    error instanceof AuthInvalidJwtError ||
    (isAuthApiError(error) && GONE_CODES.has(error.code ?? ''))
  )
}

/**
 * Who is signed in: the verified JWT (getClaims) for the session id, and
 * Auth itself (getUser) for the user and whether it is still a guest. A
 * guest who converted may hold a JWT that still says is_anonymous.
 */
export async function currentSession(
  supabase: SupabaseClient,
): Promise<CurrentSession> {
  const claims = await supabase.auth.getClaims()
  if (claims.error) {
    return sessionGone(claims.error)
      ? { kind: 'nobody' }
      : { kind: 'unavailable' }
  }
  const sub = claims.data?.claims.sub
  const sessionId = claims.data?.claims.session_id
  if (!sub) return { kind: 'nobody' }

  const user = await supabase.auth.getUser()
  if (user.error) {
    return sessionGone(user.error)
      ? { kind: 'nobody' }
      : { kind: 'unavailable' }
  }
  const session = (await supabase.auth.getSession()).data.session
  // The three reads must agree on one session, or nothing is decided.
  if (
    user.data.user.id !== sub ||
    typeof sessionId !== 'string' ||
    !session?.access_token
  ) {
    return { kind: 'unavailable' }
  }
  return {
    kind: 'user',
    user: user.data.user,
    sessionId,
    accessToken: session.access_token,
  }
}

/**
 * A Supabase client detached from the request: its cookie writes collect
 * in `cookies` instead of reaching the response, so nothing replaces the
 * page's session until the caller copies them over.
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

/** The verified claims of a guest's access token, or null. */
export async function verifiedGuestToken(
  supabase: SupabaseClient,
  accessToken: string,
) {
  const { data, error } = await supabase.auth.getClaims(accessToken)
  const claims = data?.claims
  if (
    error ||
    !claims?.sub ||
    typeof claims.session_id !== 'string' ||
    claims.is_anonymous !== true
  ) {
    return null
  }
  return { sub: claims.sub, sessionId: claims.session_id }
}

/**
 * Exchanges the browser's refresh token on the detached client and keeps
 * the result only if it is the same guest and the same session as the
 * verified access token: a mismatched pair could otherwise refresh into
 * someone else later. The client then holds (and will write) only the
 * pair Auth returned.
 */
export async function exchangeGuestSession(
  supabase: SupabaseClient,
  refreshToken: string,
  expected: { sub: string; sessionId: string },
) {
  const { data, error } = await supabase.auth.refreshSession({
    refresh_token: refreshToken,
  })
  if (error || !data.session || !data.user) return false
  const fresh = await verifiedGuestToken(supabase, data.session.access_token)
  return (
    fresh?.sub === expected.sub &&
    fresh.sessionId === expected.sessionId &&
    data.user.id === expected.sub &&
    data.user.is_anonymous === true
  )
}

/**
 * Revokes one session by its own access token (POST /logout, scope
 * local): no cookies involved, so it can't touch the session that was
 * just set. Returns whether Auth confirmed it.
 */
export async function revokeSession(accessToken: string) {
  const { url, key } = supabasePublicConfig(process.env)
  const client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  const { error } = await client.auth.admin.signOut(accessToken, 'local')
  return !error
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
