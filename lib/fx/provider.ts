/**
 * ExchangeRate-API client: the latest rates for one base currency, checked
 * strictly before anything downstream sees them.
 *
 * SERVER ONLY. The key (CURRENCY_API_KEY) must never reach a browser.
 * The `server-only` package is not installed (no new deps), so the
 * guard is a runtime check: calling this where `window` exists throws.
 * Only the trusted refresher (later part of #12) calls it.
 *
 * What a caller can rely on:
 * - Rates are decimal strings within lib/money's rate bounds, read from the
 *   JSON source text (rate-text.ts): no float ever touches a rate.
 * - Only SUPPORTED_CURRENCIES come back. A supported code the provider left
 *   out is absent, never guessed. Any bad rate fails the whole snapshot:
 *   a response with one tampered value is not trusted for the others.
 * - Errors are FxError with a fixed code and an allowlisted detail. No
 *   response body or caught error text is kept.
 * - The key travels only in the `Authorization: Bearer` header (#12 step 2,
 *   docs/fx.md §1), never in the URL, so no URL logged by Next, a fetch
 *   instrumentation or a proxy can carry it.
 *
 * Response shape (checked live 2026-12-15, GET {base}/latest/USD):
 * { result: "success", base_code, time_last_update_unix,
 *   time_next_update_unix, conversion_rates: { USD: 1, EUR: 0.9299, … } }.
 * Errors: HTTP 4xx with { result: "error", "error-type": "…" }.
 */
import {
  SUPPORTED_CURRENCIES,
  parseCurrency,
  type CurrencyCode,
} from '../money/currencies'
import { EXCHANGE_RATE_API_BASE } from './endpoint.mjs'
import { FxError, KNOWN_PROVIDER_ERRORS } from './errors'
import { MAX_CLOCK_SKEW_MS, MAX_UPDATE_INTERVAL_MS } from './policy'
import { providerRateToDecimal } from './rate-text'

export const PROVIDER_TIMEOUT_MS = 10_000
/**
 * A real answer is ~3 KB (166 codes). The body is read as a stream and
 * cancelled as soon as it passes this, so a huge or endless answer is
 * never buffered.
 */
export const MAX_RESPONSE_BYTES = 64 * 1024
const API_KEY = /^[A-Za-z0-9]{1,64}$/

/** One validated provider answer. */
export interface ProviderSnapshot {
  readonly base: CurrencyCode
  /** "1 base = rates[code] code". Always has base: "1". */
  readonly rates: Readonly<Partial<Record<CurrencyCode, string>>>
  /** When the provider last updated these rates. */
  readonly providerUpdatedAt: Date
  /** When the provider says new rates will be out. Don't ask before. */
  readonly nextUpdateAt: Date
}

export interface FetchLatestOptions {
  /** Defaults to process.env.CURRENCY_API_KEY. */
  apiKey?: string
  /** Injected in tests; defaults to the global fetch. */
  fetch?: typeof fetch
  /** The whole request, body included. */
  timeoutMs?: number
  /** Our clock, for the timestamp checks. Injected in tests. */
  now?: Date
}

export async function fetchLatestRates(
  base: CurrencyCode,
  options: FetchLatestOptions = {},
): Promise<ProviderSnapshot> {
  if (typeof window !== 'undefined') throw new FxError('NOT_ON_SERVER')
  parseCurrency(base) // runtime check: a typed caller can still pass junk
  const apiKey = options.apiKey ?? process.env.CURRENCY_API_KEY
  if (!apiKey) throw new FxError('MISSING_KEY')
  // Alphanumeric only: the key goes into a header, so CR, LF or any other
  // byte that could split or bend the request is refused before sending.
  if (!API_KEY.test(apiKey)) throw new FxError('INVALID_KEY_FORMAT')

  const doFetch = options.fetch ?? fetch
  const nowMs = (options.now ?? new Date()).getTime()
  const signal = AbortSignal.timeout(options.timeoutMs ?? PROVIDER_TIMEOUT_MS)
  let text: string
  let status: number
  try {
    const response = await doFetch(`${EXCHANGE_RATE_API_BASE}/latest/${base}`, {
      redirect: 'error',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      signal,
    })
    status = response.status
    if (status >= 500) {
      await response.body?.cancel().catch(() => {})
      throw new FxError('PROVIDER_UNAVAILABLE', `http-${status}`)
    }
    text = await readBounded(response, signal)
  } catch (error) {
    if (error instanceof FxError) throw error
    // No `cause`: an error's text is not ours to log (it could echo the
    // request, headers included).
    const name = (error as { name?: unknown } | null)?.name
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new FxError('PROVIDER_TIMEOUT')
    }
    throw new FxError('PROVIDER_UNAVAILABLE')
  }

  if (status < 200 || status > 299) {
    let type: unknown
    try {
      type = (JSON.parse(text) as Body | null)?.['error-type']
    } catch {
      // not JSON: report the status only
    }
    throw rejected(type, `http-${status}`)
  }
  const { body, rateSources } = parseWithSources(text)
  if (body.result === 'error') throw rejected(body['error-type'], 'other')
  if (body.result !== 'success') throw new FxError('INVALID_RESPONSE')
  if (body.base_code !== base) throw new FxError('INVALID_RESPONSE')

  const updatedUnix = body.time_last_update_unix
  const nextUnix = body.time_next_update_unix
  if (
    !isUnixSeconds(updatedUnix) ||
    !isUnixSeconds(nextUnix) ||
    nextUnix <= updatedUnix ||
    // Longer than the daily plan allows: a far-future next-update would
    // otherwise keep these rates "fresh" for years.
    (nextUnix - updatedUnix) * 1000 > MAX_UPDATE_INTERVAL_MS ||
    // Rates from the future: our clock or theirs is wrong; trust neither.
    updatedUnix * 1000 > nowMs + MAX_CLOCK_SKEW_MS
  ) {
    throw new FxError('INVALID_RESPONSE')
  }
  // An old snapshot (next update already past) is still valid: policy.ts
  // reports it as stale.

  if (!rateSources) throw new FxError('INVALID_RESPONSE')
  // The base must be exactly 1 as sent, before any rounding: "1.0000000000001"
  // would round to "1" and pass a check made afterwards.
  if (!/^1(?:\.0+)?$/.test(rateSources[base] ?? '')) {
    throw new FxError('INVALID_RESPONSE')
  }
  const rates: Partial<Record<CurrencyCode, string>> = {}
  for (const code of SUPPORTED_CURRENCIES) {
    if (!Object.hasOwn(rateSources, code)) continue
    const source = rateSources[code]
    if (source === undefined) throw new FxError('INVALID_RESPONSE') // not a number
    let rate: string
    try {
      rate = providerRateToDecimal(source)
    } catch {
      throw new FxError('INVALID_RESPONSE')
    }
    rates[code] = rate
  }

  return {
    base,
    rates,
    providerUpdatedAt: new Date(updatedUnix * 1000),
    nextUpdateAt: new Date(nextUnix * 1000),
  }
}

/**
 * The body as UTF-8 text, read chunk by chunk: past MAX_RESPONSE_BYTES the
 * stream is cancelled (INVALID_RESPONSE). The timeout covers the body too:
 * on abort the reader is cancelled and the abort reason (a TimeoutError)
 * is thrown, whether or not the fetch implementation errors the stream.
 */
async function readBounded(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  const body = response.body
  if (!body) return ''
  const reader = body.getReader()
  const onAbort = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', onAbort, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (signal.aborted) throw signal.reason
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {})
        throw new FxError('INVALID_RESPONSE')
      }
      text += decodeChunk(decoder, value)
    }
    return text + decodeChunk(decoder)
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Invalid UTF-8 is a bad response, not a network error. */
function decodeChunk(decoder: TextDecoder, chunk?: Uint8Array): string {
  try {
    return chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode()
  } catch {
    throw new FxError('INVALID_RESPONSE')
  }
}

/** PROVIDER_REJECTED with a known error-type, else the fallback detail. */
function rejected(type: unknown, fallback: string): FxError {
  const known = (KNOWN_PROVIDER_ERRORS as readonly unknown[]).includes(type)
  return new FxError('PROVIDER_REJECTED', known ? (type as string) : fallback)
}

/** A whole, positive number of seconds that a Date can hold. */
function isUnixSeconds(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 8.64e12 // Date's limit, in seconds
  )
}

type Body = Record<string, unknown>

/**
 * JSON.parse, keeping the source text of every number directly inside
 * `conversion_rates`. Returns rateSources = null when that key is missing
 * or not a plain object. A rate that isn't a JSON number maps to
 * undefined, so the caller rejects it by name.
 *
 * The reviver's third argument (`context.source`, "JSON.parse source text
 * access") is in Node 24 / V8 13. If a runtime lacks it, no source is seen
 * and every rate is rejected: fail closed, never fall back to floats.
 */
function parseWithSources(text: string): {
  body: Body
  rateSources: Record<string, string | undefined> | null
} {
  // Sources by holder object: `this` in a reviver is the object a key
  // belongs to, so after parsing we pick the conversion_rates holder.
  const byHolder = new Map<object, Record<string, string | undefined>>()
  let parsed: unknown
  try {
    parsed = JSON.parse(
      text,
      function (
        this: object,
        key: string,
        value: unknown,
        context?: { source?: string },
      ) {
        let sources = byHolder.get(this)
        if (!sources) {
          sources = Object.create(null) as Record<string, string | undefined>
          byHolder.set(this, sources)
        }
        sources[key] =
          typeof value === 'number' && typeof context?.source === 'string'
            ? context.source
            : undefined
        return value
      },
    )
  } catch {
    throw new FxError('INVALID_RESPONSE')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new FxError('INVALID_RESPONSE')
  }
  const body = parsed as Body
  const rates = body.conversion_rates
  const isPlainObject =
    typeof rates === 'object' && rates !== null && !Array.isArray(rates)
  return {
    body,
    rateSources: isPlainObject ? (byHolder.get(rates) ?? null) : null,
  }
}
