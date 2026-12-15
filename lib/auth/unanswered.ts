/**
 * Auth couldn't answer (rate limit, timeout, server fault): an HTTP status
 * that says nothing about the session. The one definition the session
 * cookie guard (lib/supabase/session-client.ts) and isRetryable
 * (forms.ts) share, so a refresh whose cookies are kept is also one the
 * proxy and the actions treat as "try again".
 */
export function unansweredStatus(status: number | undefined) {
  const s = status ?? 0
  return s === 429 || s === 408 || s >= 500
}
