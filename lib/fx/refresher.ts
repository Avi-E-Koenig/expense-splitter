/**
 * The rate refresher's request handling (#12 step 2, docs/fx.md §4), for
 * GET /api/fx/refresh. The route wires the real dependencies; everything
 * that decides is here, so it is unit-tested with a stubbed provider and
 * DB.
 *
 * Order, and what each step may answer (bodies are small status JSON and
 * never carry an error's text, a value or a key):
 * 1. No CRON_SECRET: 503, nothing called (fails closed).
 * 2. `Authorization: Bearer <CRON_SECRET>`, compared as SHA-256 digests
 *    with timingSafeEqual (fixed length, whatever was sent): else 401.
 * 3. `?check=1`: 204, or 503 naming the missing variables. No claim, no
 *    provider call, no budget spent.
 * 4. FX_REFRESHER_LIVE off: 503 `disabled` (the launch switch).
 * 5. No usable secret-key config: 503 naming SUPABASE_SECRET_KEY.
 * 6. fx_claim_refresh: NULL → 200 `skipped` (not due, cooling down,
 *    breaker open, lease held or budget spent: the DB decides).
 * 7. Fetch USD; on any failure fx_record_failure(token, code) → 502.
 * 8. fx_apply_snapshot. A known snapshot refusal (APPLY_CODES) is
 *    recorded the same way → 502. Any other apply error is recorded as
 *    APPLY_FAILED (transient) → 500 `error`, step `apply`: a DB call
 *    failed, which docs/release.md keeps apart from a refused snapshot.
 *    Success → 200 `refreshed`.
 *
 * The failure code sent to the DB is ours (an FxError code, a known
 * provider error-type, or a known apply refusal), never error text. The DB
 * decides breaker (quota or credential) versus transient.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { FxError, KNOWN_PROVIDER_ERRORS } from './errors'
import type { ProviderSnapshot } from './provider'

/** The claim's lease: the provider's 10 s timeout plus the apply, with room. */
export const LEASE_SECONDS = 60

/** fx_apply_snapshot refusals passed on by name (see the migration). */
const APPLY_CODES = [
  'SNAPSHOT_NOT_NEWER',
  'SNAPSHOT_IN_FUTURE',
  'INVALID_TIMES',
  'INVALID_RATES',
  'INVALID_RATE',
  'NO_RATES',
] as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Env = Record<string, string | undefined>

/** What the route needs from supabase-js: `client.rpc(name, args)`. */
export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message?: unknown } | null }>

export interface RefreshDeps {
  env: Env
  /** lib/features.ts FX_REFRESHER_LIVE. */
  live: boolean
  /** lib/deploy-env.ts hasAdminConfig. */
  hasAdminConfig: (env: Env) => boolean
  /** Builds the secret-key client; called only after every check passed. */
  rpc: () => Rpc
  /** fetchLatestRates('USD'). */
  fetchRates: () => Promise<ProviderSnapshot>
  /** One line per run: codes and counts only. */
  log: (line: string) => void
}

export type RefreshBody =
  | { result: 'not-configured'; missing?: string[] }
  | { result: 'unauthorized' }
  | { result: 'disabled' }
  | { result: 'skipped' }
  | { result: 'refreshed'; quotes: number }
  | { result: 'failed'; code: string; breaker: boolean }
  | { result: 'lease-lost' }
  | { result: 'error'; step: 'claim' | 'record' | 'apply' | 'unexpected' }

export interface RefreshResponse {
  status: number
  /** null: an empty body (204). */
  body: RefreshBody | null
}

const digest = (text: string) => createHash('sha256').update(text).digest()

/** `Bearer <secret>`, exactly, compared in constant time. */
export function bearerMatches(header: unknown, secret: string): boolean {
  const sent = typeof header === 'string' ? header : ''
  return timingSafeEqual(digest(sent), digest(`Bearer ${secret}`))
}

/** The code recorded for a failed fetch: ours, never error text. */
export function failureCode(error: unknown): string {
  if (!(error instanceof FxError)) return 'UNEXPECTED'
  if (
    error.code === 'PROVIDER_REJECTED' &&
    (KNOWN_PROVIDER_ERRORS as readonly unknown[]).includes(error.detail)
  ) {
    return error.detail as string
  }
  return error.code
}

function applyCode(message: unknown): string {
  return (APPLY_CODES as readonly unknown[]).includes(message)
    ? (message as string)
    : 'APPLY_FAILED'
}

export async function handleRefresh(
  request: { authorization: string | null; check: boolean },
  deps: RefreshDeps,
): Promise<RefreshResponse> {
  const { env, log } = deps
  const secret = env.CRON_SECRET
  if (!secret) return { status: 503, body: { result: 'not-configured' } }
  if (!bearerMatches(request.authorization, secret)) {
    return { status: 401, body: { result: 'unauthorized' } }
  }

  const adminReady = deps.hasAdminConfig(env)
  if (request.check) {
    const missing = [
      ...(env.CURRENCY_API_KEY ? [] : ['CURRENCY_API_KEY']),
      ...(adminReady ? [] : ['SUPABASE_SECRET_KEY']),
    ]
    return missing.length
      ? { status: 503, body: { result: 'not-configured', missing } }
      : { status: 204, body: null }
  }
  if (!deps.live) return { status: 503, body: { result: 'disabled' } }
  if (!adminReady) {
    return {
      status: 503,
      body: { result: 'not-configured', missing: ['SUPABASE_SECRET_KEY'] },
    }
  }

  const rpc = deps.rpc()
  const claimed = await rpc('fx_claim_refresh', {
    p_lease_seconds: LEASE_SECONDS,
  })
  if (claimed.error || (claimed.data !== null && !isUuid(claimed.data))) {
    log('fx-refresh: claim failed')
    return { status: 500, body: { result: 'error', step: 'claim' } }
  }
  if (claimed.data === null) {
    log('fx-refresh: skipped')
    return { status: 200, body: { result: 'skipped' } }
  }
  const token = claimed.data as string

  let snapshot: ProviderSnapshot
  try {
    snapshot = await deps.fetchRates()
  } catch (error) {
    return recordFailure(rpc, token, failureCode(error), log)
  }

  const applied = await rpc('fx_apply_snapshot', {
    p_token: token,
    p_provider_updated_at: snapshot.providerUpdatedAt.toISOString(),
    p_next_update_at: snapshot.nextUpdateAt.toISOString(),
    // The base (USD: "1") rides along; the RPC drops it.
    p_rates: snapshot.rates,
  })
  if (applied.error) {
    if (applied.error.message === 'LEASE_NOT_HELD') {
      log('fx-refresh: lease lost before apply')
      return { status: 409, body: { result: 'lease-lost' } }
    }
    const code = applyCode(applied.error.message)
    return recordFailure(rpc, token, code, log, code === 'APPLY_FAILED')
  }
  const quotes = (applied.data as { quotes?: unknown } | null)?.quotes
  if (typeof quotes !== 'number' || !Number.isSafeInteger(quotes)) {
    log('fx-refresh: apply answered an unexpected shape')
    return { status: 500, body: { result: 'error', step: 'apply' } }
  }
  log(`fx-refresh: refreshed ${quotes} quotes`)
  return { status: 200, body: { result: 'refreshed', quotes } }
}

async function recordFailure(
  rpc: Rpc,
  token: string,
  code: string,
  log: (line: string) => void,
  /** An unexpected apply error: recorded, but answered as a DB failure. */
  applyError = false,
): Promise<RefreshResponse> {
  const recorded = await rpc('fx_record_failure', {
    p_token: token,
    p_code: code,
  })
  if (recorded.error) {
    if (recorded.error.message === 'LEASE_NOT_HELD') {
      log(`fx-refresh: ${code}, lease lost before recording`)
      return { status: 409, body: { result: 'lease-lost' } }
    }
    log(`fx-refresh: ${code}, recording failed`)
    return { status: 500, body: { result: 'error', step: 'record' } }
  }
  // fx_record_failure returns breaker_until, or null when it is closed.
  const breaker = recorded.data !== null
  if (applyError) {
    log(`fx-refresh: apply failed, recorded ${code}`)
    return { status: 500, body: { result: 'error', step: 'apply' } }
  }
  log(`fx-refresh: failed ${code}${breaker ? ', breaker open' : ''}`)
  return { status: 502, body: { result: 'failed', code, breaker } }
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}
