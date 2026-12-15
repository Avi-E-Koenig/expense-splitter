// Every test mocks fetch: no test calls the provider.
import { EXCHANGE_RATE_API_BASE } from './endpoint.mjs'
import { FxError } from './errors'
import { MAX_RESPONSE_CHARS, fetchLatestRates } from './provider'

const KEY = 'FAKEkey12345'
const LAST = 1797292801 // Tue, 15 Dec 2026 00:00:01 UTC
const NEXT = 1797379201

/** The real answer's shape, as raw JSON text so number spellings survive. */
const successText = (
  rates = '"USD":1,"EUR":0.9299,"JPY":161.7623,"KWD":0.3140,"XAF":610.12',
  base = 'USD',
) =>
  `{"result":"success","documentation":"https://www.exchangerate-api.com/docs","terms_of_use":"https://www.exchangerate-api.com/terms","time_last_update_unix":${LAST},"time_last_update_utc":"Tue, 15 Dec 2026 00:00:01 +0000","time_next_update_unix":${NEXT},"time_next_update_utc":"Wed, 16 Dec 2026 00:00:01 +0000","base_code":"${base}","conversion_rates":{${rates}}}`

const reply = (text: string, status = 200) =>
  vi.fn(async () => new Response(text, { status }))

async function failure(promise: Promise<unknown>) {
  try {
    await promise
  } catch (e) {
    if (!(e instanceof FxError)) throw e
    return e
  }
  throw new Error('expected an FxError')
}

beforeEach(() => {
  // jsdom defines window; the client refuses to run where it exists.
  vi.stubGlobal('window', undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('fetchLatestRates', () => {
  it('returns supported rates as exact decimal strings', async () => {
    const fetch = reply(successText())
    const snapshot = await fetchLatestRates('USD', { apiKey: KEY, fetch })
    expect(snapshot).toEqual({
      base: 'USD',
      rates: { USD: '1', EUR: '0.9299', JPY: '161.7623', KWD: '0.314' },
      providerUpdatedAt: new Date(LAST * 1000),
      nextUpdateAt: new Date(NEXT * 1000),
    })
  })

  it('calls the fixed origin, refuses redirects, sets a timeout, skips caches', async () => {
    const fetch = reply(successText())
    await fetchLatestRates('USD', { apiKey: KEY, fetch })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${EXCHANGE_RATE_API_BASE}/${KEY}/latest/USD`)
    expect(init.redirect).toBe('error')
    expect(init.cache).toBe('no-store')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('reads the key from CURRENCY_API_KEY by default', async () => {
    vi.stubEnv('CURRENCY_API_KEY', KEY)
    const fetch = reply(successText())
    await fetchLatestRates('USD', { fetch })
    expect(String(fetch.mock.calls[0]?.[0 as never])).toContain(`/${KEY}/`)
  })

  it.each([
    ['missing', undefined, 'MISSING_KEY'],
    ['empty', '', 'MISSING_KEY'],
    ['with a slash', 'abc/def', 'INVALID_KEY_FORMAT'],
    ['with a query', 'abc?x=1', 'INVALID_KEY_FORMAT'],
  ])('refuses a key that is %s, before any request', async (_, key, code) => {
    vi.stubEnv('CURRENCY_API_KEY', '')
    const fetch = reply(successText())
    const error = await failure(fetchLatestRates('USD', { apiKey: key, fetch }))
    expect(error.code).toBe(code)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses to run in a browser', async () => {
    vi.stubGlobal('window', {})
    const fetch = reply(successText())
    const error = await failure(fetchLatestRates('USD', { apiKey: KEY, fetch }))
    expect(error.code).toBe('NOT_ON_SERVER')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses an unsupported base before any request', async () => {
    const fetch = reply(successText())
    await expect(
      fetchLatestRates('XAF' as never, { apiKey: KEY, fetch }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CURRENCY' })
    expect(fetch).not.toHaveBeenCalled()
  })

  describe('outages', () => {
    it('maps a network error (or a refused redirect) to PROVIDER_UNAVAILABLE, without its text', async () => {
      const fetch = vi.fn(async () => {
        throw new TypeError(`fetch failed for ${EXCHANGE_RATE_API_BASE}/${KEY}`)
      })
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch }),
      )
      expect(error.code).toBe('PROVIDER_UNAVAILABLE')
      expect(error.message).not.toContain(KEY)
      expect(error.cause).toBeUndefined()
    })

    it('times out', async () => {
      const fetch = vi.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(init?.signal?.reason),
            )
          }),
      )
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch, timeoutMs: 20 }),
      )
      expect(error.code).toBe('PROVIDER_TIMEOUT')
    })

    it.each([500, 502, 503])(
      'maps HTTP %i to PROVIDER_UNAVAILABLE',
      async (status) => {
        const fetch = reply(`oops ${KEY}`, status)
        const error = await failure(
          fetchLatestRates('USD', { apiKey: KEY, fetch }),
        )
        expect(error.code).toBe('PROVIDER_UNAVAILABLE')
        expect(error.detail).toBe(`http-${status}`)
        expect(error.message).not.toContain(KEY)
      },
    )
  })

  describe('provider errors', () => {
    it.each([
      'invalid-key',
      'quota-reached',
      'inactive-account',
      'unsupported-code',
    ])('passes on the known error-type %s', async (type) => {
      const fetch = reply(`{"result":"error","error-type":"${type}"}`, 404)
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch }),
      )
      expect(error.code).toBe('PROVIDER_REJECTED')
      expect(error.detail).toBe(type)
    })

    it('hides an unknown error-type (it could carry anything)', async () => {
      const fetch = reply(`{"result":"error","error-type":"leak ${KEY}"}`, 403)
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch }),
      )
      expect(error.detail).toBe('http-403')
      expect(error.message).not.toContain(KEY)
    })

    it('reports a non-JSON 4xx by status only', async () => {
      const fetch = reply(`<html>${KEY}</html>`, 429)
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch }),
      )
      expect(error).toMatchObject({
        code: 'PROVIDER_REJECTED',
        detail: 'http-429',
      })
    })

    it('treats a 200 with result "error" as rejected', async () => {
      const fetch = reply('{"result":"error","error-type":"quota-reached"}')
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch }),
      )
      expect(error).toMatchObject({
        code: 'PROVIDER_REJECTED',
        detail: 'quota-reached',
      })
    })
  })

  describe('tampered or malformed answers', () => {
    const replace = (from: string, to: string) =>
      successText().replace(from, to)
    it.each([
      ['not JSON', 'not json'],
      ['a JSON array', '[]'],
      ['JSON null', 'null'],
      ['too large', `${successText()}${' '.repeat(MAX_RESPONSE_CHARS)}`],
      ['result not success', replace('"result":"success"', '"result":"ok"')],
      ['a different base', successText(undefined, 'EUR')],
      ['no conversion_rates', replace('"conversion_rates"', '"rates"')],
      [
        'conversion_rates as an array',
        successText().replace(
          /"conversion_rates":\{[^}]*\}/,
          '"conversion_rates":[1,2]',
        ),
      ],
      ['a negative rate', successText('"USD":1,"EUR":-0.92')],
      ['a zero rate', successText('"USD":1,"EUR":0')],
      ['a rate as a string', successText('"USD":1,"EUR":"0.92"')],
      ['a null rate', successText('"USD":1,"EUR":null')],
      ['a rate of 1e9', successText('"USD":1,"EUR":1000000000')],
      ['a rate that rounds to 0', successText('"USD":1,"EUR":1e-13')],
      ['a base rate other than 1', successText('"USD":1.01,"EUR":0.92')],
      ['no base rate', successText('"EUR":0.92')],
      [
        'next update not after last',
        replace(
          `"time_next_update_unix":${NEXT}`,
          `"time_next_update_unix":${LAST}`,
        ),
      ],
      [
        'a fractional timestamp',
        replace(
          `"time_last_update_unix":${LAST}`,
          `"time_last_update_unix":${LAST}.5`,
        ),
      ],
      [
        'a string timestamp',
        replace(
          `"time_next_update_unix":${NEXT}`,
          `"time_next_update_unix":"${NEXT}"`,
        ),
      ],
    ])('rejects %s', async (_, text) => {
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, fetch: reply(text) }),
      )
      expect(error.code).toBe('INVALID_RESPONSE')
    })

    it('ignores unsupported codes, even malformed ones', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        fetch: reply(successText('"USD":1,"EUR":0.92,"XAF":-5,"ZZZ":"x"')),
      })
      expect(snapshot.rates).toEqual({ USD: '1', EUR: '0.92' })
    })

    it('leaves out a supported code the provider omitted, rather than guessing', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        fetch: reply(successText('"USD":1,"EUR":0.92')),
      })
      expect(snapshot.rates.GBP).toBeUndefined()
    })

    it('keeps the provider’s digits, not a float’s', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        fetch: reply(
          successText('"USD":1,"EUR":0.30000000000000004,"JPY":1.5e-7'),
        ),
      })
      expect(snapshot.rates).toMatchObject({ EUR: '0.3', JPY: '0.00000015' })
    })

    it('keeps digits a double cannot hold', async () => {
      // As a double this is 123456789.12345679: 13 of its digits survive.
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        fetch: reply(successText('"USD":1,"KRW":123456789.123456789012')),
      })
      expect(snapshot.rates.KRW).toBe('123456789.123456789012')
    })

    it('ignores a nested conversion_rates-like object elsewhere', async () => {
      const text = successText().replace(
        '"documentation":',
        '"extra":{"conversion_rates":{"EUR":-1}},"documentation":',
      )
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        fetch: reply(text),
      })
      expect(snapshot.rates.EUR).toBe('0.9299')
    })
  })
})
