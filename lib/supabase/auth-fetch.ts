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

/** One upkeep attempt (answer AND body) may take this long. */
export const AUTH_ATTEMPT_TIMEOUT_MS = 3_000

/**
 * A run of unanswered upkeep calls (timeouts, network errors, 5xx, 408,
 * 429) of one client (one request) gets this much wall time, auth-js's
 * retry sleeps included, counted from the run's first attempt; an answer
 * from Auth ends the run. A failure that leaves no room for auth-js's next
 * attempt (its backoff, plus MIN_ATTEMPT_MS) is final: a 408 right away.
 * The proxy and the page can each spend one budget: about 8 s, inside
 * #58's 10 s.
 *
 * Refresh-token rotation: an abandoned attempt may have rotated the token
 * on Auth's side, and auth-js's retry (and the visitor's next request)
 * presents the same, now parent, token. Supabase Auth returns the active
 * session for the PARENT of the currently active refresh token at any
 * time (supabase/auth internal/tokens/service.go RefreshTokenGrant: v1
 * `activeRefreshToken.Parent == token`, v2 `counterDifference == 1`, no
 * time check; docs: auth/sessions "If the parent of the currently active
 * refresh token ... is being used, the active token will be returned").
 * So one lost answer never revokes. Only an older ancestor outside
 * refresh_token_reuse_interval does, which a lost answer alone can't
 * produce. That interval is 10 s with rotation on everywhere: locally
 * (supabase/config.jsonc) and on staging and production (Auth config read
 * 2026-12-16 for #58). Every retry of one run starts within this 4 s
 * budget of the first, so retries stay inside it as well.
 */
export const AUTH_REFRESH_BUDGET_MS = 4_000

/** Not worth starting an attempt with less time than this left. */
export const MIN_ATTEMPT_MS = 500

/** auth-js's sleep before retry n+1 after n failed attempts (GoTrueClient _refreshAccessToken: 200 * 2^(attempt-1)). */
const backoffAfter = (failures: number) => 200 * 2 ** (failures - 1)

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
class InvalidAnswer extends Error {
  constructor() {
    super('Auth answered invalid JSON')
  }
}

// Every upkeep endpoint (refresh, GET /user, JWKS) answers JSON, and
// auth-js parses a 2xx from them: an empty 2xx (204 included) is no answer.
// Calls that may answer 204 (sign-out) aren't upkeep and never get here.
const isSuccess = (status: number) => status >= 200 && status < 300

function isJson(body: ArrayBuffer) {
  try {
    JSON.parse(new TextDecoder().decode(body))
    return true
  } catch {
    return false
  }
}

export function boundedAuthFetch(
  base: () => typeof fetch = () => globalThis.fetch,
  now: () => number = Date.now,
): typeof fetch {
  let run: { since: number; failures: number } | null = null
  return async (input, init) => {
    if (!isSessionUpkeep(input, init)) return base()(input, init)
    const caller =
      init?.signal ?? (input instanceof Request ? input.signal : null)
    // A cancelled caller hears its cancellation, never a synthetic 408.
    caller?.throwIfAborted()
    const current = (run ??= { since: now(), failures: 0 })
    const left = () => AUTH_REFRESH_BUDGET_MS - (now() - current.since)
    if (left() < MIN_ATTEMPT_MS) return timedOut()
    // After this failure, is there room for auth-js's next attempt?
    const roomForAnother = () =>
      left() - backoffAfter(++current.failures) >= MIN_ATTEMPT_MS
    const timeout = new AbortController()
    const timer = setTimeout(
      () =>
        timeout.abort(
          new DOMException('Auth upkeep timed out', 'TimeoutError'),
        ),
      Math.min(AUTH_ATTEMPT_TIMEOUT_MS, left()),
    )
    const signal = caller
      ? AbortSignal.any([caller, timeout.signal])
      : timeout.signal
    try {
      const response = await base()(input, { ...init, signal })
      // Headers aren't an answer: the body must arrive in time too, or a
      // stalled body would hang auth-js's JSON parse.
      const body = await response.arrayBuffer()
      // A 2xx auth-js can't parse is no answer either: it would retry
      // that as a network error, outside the budget.
      if (isSuccess(response.status) && !isJson(body)) {
        throw new InvalidAnswer()
      }
      const empty = [101, 204, 205, 304].includes(response.status)
      const buffered = new Response(empty ? null : body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
      if (!unansweredStatus(response.status)) {
        run = null // Auth answered: the run is over.
        return buffered
      }
      return roomForAnother() ? buffered : timedOut()
    } catch (error) {
      // The caller's own abort: as before.
      if (caller?.aborted) throw error
      // auth-js sees an unparseable answer as a network error, as before.
      if (error instanceof InvalidAnswer)
        return roomForAnother()
          ? Promise.reject(new TypeError(error.message))
          : timedOut()
      // Abandoned by us, or a network failure: auth-js retries (same
      // token) while there's room; after that, the final answer.
      if (roomForAnother()) throw error
      return timedOut()
    } finally {
      clearTimeout(timer)
    }
  }
}
