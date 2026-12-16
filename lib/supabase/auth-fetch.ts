/**
 * Session upkeep must not hang when Auth is down (#58). auth-js retries a
 * refresh that fails with a network error or a 5xx, with backoff, for up
 * to 30 s per call (GoTrueClient _refreshAccessToken, auth-js 2.120.1),
 * and a request can refresh more than once (the proxy, then the page):
 * about 60 s before the visitor saw "try again".
 *
 * A fetch for the server-side clients that bounds only the calls that
 * keep a session alive: the token refresh, GET /user and the JWKS that
 * getClaims reads. Calls a person starts (sign-in, sign-up, verify,
 * recover, update user, reauthenticate, sign-out) keep auth-js's own
 * timing: CAPTCHA and email sending can be legitimately slow, and a
 * synthetic timeout there would read as a failure the person caused.
 */

import { unansweredStatus } from '@/lib/auth/unanswered'

/** One upkeep attempt may take this long before it's abandoned. */
export const AUTH_ATTEMPT_TIMEOUT_MS = 3_000

/**
 * A run of unanswered upkeep calls (timeouts, 5xx, 408, 429) of one
 * client (one request) shares this budget; an answer from Auth resets it. Within
 * it, a timed-out or 5xx refresh is retried by auth-js as before; once it
 * is spent the next call is answered with a 408 without reaching Auth.
 *
 * Why it may not exceed the refresh-token reuse interval: rotation is
 * committed by Auth, and an abandoned attempt may have rotated the token.
 * auth-js retries with the SAME refresh token, which Auth accepts within
 * refresh_token_reuse_interval (it answers with the rotated session);
 * past it, Auth treats the old token as stolen and revokes the whole
 * session family. Every attempt of one request starts within this budget
 * of the first, so 4 s keeps them inside the interval (10 s: Supabase's
 * default, supabase/config.jsonc locally; hosted values checked for #58).
 */
export const AUTH_REFRESH_BUDGET_MS = 4_000

/**
 * The answer once the budget is spent. auth-js does not retry a 408
 * (lib/fetch.js NETWORK_ERROR_CODES has only 500-504 and 520-530; a JSON
 * body makes it an AuthApiError), so its retry loop stops; the session
 * cookie guard and isRetryable (unansweredStatus) read 408 as "Auth
 * couldn't answer": the cookies stay and the visitor is told to try again.
 */
function timedOut() {
  return Response.json(
    { code: 'request_timeout', msg: 'Auth did not answer in time' },
    { status: 408, headers: { 'x-supabase-api-version': '2024-01-01' } },
  )
}

const urlOf = (input: RequestInfo | URL) =>
  new URL(input instanceof Request ? input.url : String(input))

/** Session upkeep: the only Auth calls the budget covers. */
export function isSessionUpkeep(
  input: RequestInfo | URL,
  init?: RequestInit,
): boolean {
  const url = urlOf(input)
  const method = (
    init?.method ?? (input instanceof Request ? input.method : 'GET')
  ).toUpperCase()
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.includes('/auth/v1/')) return false
  const tail = path.slice(path.indexOf('/auth/v1/') + '/auth/v1'.length)
  if (tail === '/token')
    return (
      method === 'POST' &&
      url.searchParams.get('grant_type') === 'refresh_token'
    )
  if (tail === '/user') return method === 'GET'
  if (tail === '/.well-known/jwks.json') return method === 'GET'
  return false
}

/**
 * A fetch with the upkeep budget; one per client. `base` is looked up per
 * call (a test's stubbed global fetch), `now` is injectable for tests.
 */
export function boundedAuthFetch(
  base: () => typeof fetch = () => globalThis.fetch,
  now: () => number = Date.now,
): typeof fetch {
  let startedAt: number | null = null
  return async (input, init) => {
    if (!isSessionUpkeep(input, init)) return base()(input, init)
    const since = (startedAt ??= now())
    const left = AUTH_REFRESH_BUDGET_MS - (now() - since)
    if (left <= 0) return timedOut()
    const timer = AbortSignal.timeout(Math.min(AUTH_ATTEMPT_TIMEOUT_MS, left))
    const caller =
      init?.signal ?? (input instanceof Request ? input.signal : null)
    const signal = caller ? AbortSignal.any([caller, timer]) : timer
    try {
      const response = await base()(input, { ...init, signal })
      // Auth answered: the budget covers only a run of unanswered calls,
      // so a later upkeep call in a slow request still reaches Auth.
      if (!unansweredStatus(response.status)) startedAt = null
      return response
    } catch (error) {
      // The caller's own abort, or a real network failure: as before.
      if (!timer.aborted || caller?.aborted) throw error
      // Abandoned by us: auth-js retries (same token, inside the reuse
      // interval) while budget is left; after that, the final answer.
      if (AUTH_REFRESH_BUDGET_MS - (now() - since) > 0) throw error
      return timedOut()
    }
  }
}
