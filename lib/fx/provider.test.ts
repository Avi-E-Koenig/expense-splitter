// Every test mocks fetch: no test calls the provider.
import { EXCHANGE_RATE_API_BASE } from './endpoint.mjs'
import { FxError } from './errors'
import { MAX_CLOCK_SKEW_MS, MAX_UPDATE_INTERVAL_MS } from './policy'
import { MAX_RESPONSE_BYTES, fetchLatestRates } from './provider'

const KEY = 'FAKEkey12345'
const LAST = 1797292801 // Tue, 15 Dec 2026 00:00:01 UTC
const NEXT = 1797379201
/** Our clock in tests: noon on the day of LAST. */
const NOW = new Date('2026-12-15T12:00:00Z')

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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('fetchLatestRates', () => {
  it('returns supported rates as exact decimal strings', async () => {
    const fetch = reply(successText())
    const snapshot = await fetchLatestRates('USD', {
      apiKey: KEY,
      now: NOW,
      fetch,
    })
    expect(snapshot).toEqual({
      base: 'USD',
      rates: { USD: '1', EUR: '0.9299', JPY: '161.7623', KWD: '0.314' },
      providerUpdatedAt: new Date(LAST * 1000),
      nextUpdateAt: new Date(NEXT * 1000),
    })
  })

  it('calls the fixed origin, refuses redirects, sets a timeout, skips caches', async () => {
    const fetch = reply(successText())
    await fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${EXCHANGE_RATE_API_BASE}/latest/USD`)
    expect(url).not.toContain(KEY)
    expect(init.redirect).toBe('error')
    expect(init.cache).toBe('no-store')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('reads the key from CURRENCY_API_KEY by default', async () => {
    vi.stubEnv('CURRENCY_API_KEY', KEY)
    const fetch = reply(successText())
    await fetchLatestRates('USD', { fetch, now: NOW })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).not.toContain(KEY)
    expect(init.headers).toEqual({
      accept: 'application/json',
      authorization: `Bearer ${KEY}`,
    })
  })

  it('sends the key only as the Bearer header, never in the URL (docs/fx.md §1)', async () => {
    const fetch = reply(successText())
    await fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(new URL(url).pathname).toBe(
      `${new URL(EXCHANGE_RATE_API_BASE).pathname}/latest/USD`,
    )
    expect(new URL(url).search).toBe('')
    expect(new URL(url).username + new URL(url).password).toBe('')
    const headers = new Headers(init.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect([...headers.keys()].sort()).toEqual(['accept', 'authorization'])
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
    const error = await failure(
      fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
    )
    expect(error.code).toBe('NOT_ON_SERVER')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses an unsupported base before any request', async () => {
    const fetch = reply(successText())
    await expect(
      fetchLatestRates('XAF' as never, { apiKey: KEY, now: NOW, fetch }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CURRENCY' })
    expect(fetch).not.toHaveBeenCalled()
  })

  describe('outages', () => {
    it('maps a network error (or a refused redirect) to PROVIDER_UNAVAILABLE, without its text', async () => {
      const fetch = vi.fn(async () => {
        throw new TypeError(`fetch failed for ${EXCHANGE_RATE_API_BASE}/${KEY}`)
      })
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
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
        fetchLatestRates('USD', {
          apiKey: KEY,
          now: NOW,
          fetch,
          timeoutMs: 20,
        }),
      )
      expect(error.code).toBe('PROVIDER_TIMEOUT')
    })

    it.each([500, 502, 503])(
      'maps HTTP %i to PROVIDER_UNAVAILABLE',
      async (status) => {
        const fetch = reply(`oops ${KEY}`, status)
        const error = await failure(
          fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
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
        fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
      )
      expect(error.code).toBe('PROVIDER_REJECTED')
      expect(error.detail).toBe(type)
    })

    it('hides an unknown error-type (it could carry anything)', async () => {
      const fetch = reply(`{"result":"error","error-type":"leak ${KEY}"}`, 403)
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
      )
      expect(error.detail).toBe('http-403')
      expect(error.message).not.toContain(KEY)
    })

    it('reports a non-JSON 4xx by status only', async () => {
      const fetch = reply(`<html>${KEY}</html>`, 429)
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
      )
      expect(error).toMatchObject({
        code: 'PROVIDER_REJECTED',
        detail: 'http-429',
      })
    })

    it('treats a 200 with result "error" as rejected', async () => {
      const fetch = reply('{"result":"error","error-type":"quota-reached"}')
      const error = await failure(
        fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch }),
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
      ['too large', `${successText()}${' '.repeat(MAX_RESPONSE_BYTES)}`],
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
      [
        'a base rate that only rounds to 1',
        successText('"USD":1.0000000000001,"EUR":0.92'),
      ],
      ['a base rate of 1e0', successText('"USD":1e0,"EUR":0.92')],
      [
        'a next update past the daily plan (2099)',
        replace(
          `"time_next_update_unix":${NEXT}`,
          '"time_next_update_unix":4070908800',
        ),
      ],
      [
        'a next update just past the daily plan',
        replace(
          `"time_next_update_unix":${NEXT}`,
          `"time_next_update_unix":${LAST + MAX_UPDATE_INTERVAL_MS / 1000 + 1}`,
        ),
      ],
      [
        'a last update from the future',
        successText()
          .replace(
            `"time_last_update_unix":${LAST}`,
            `"time_last_update_unix":${NOW.getTime() / 1000 + MAX_CLOCK_SKEW_MS / 1000 + 1}`,
          )
          .replace(
            `"time_next_update_unix":${NEXT}`,
            `"time_next_update_unix":${NOW.getTime() / 1000 + 86400}`,
          ),
      ],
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
        fetchLatestRates('USD', { apiKey: KEY, now: NOW, fetch: reply(text) }),
      )
      expect(error.code).toBe('INVALID_RESPONSE')
    })

    it('ignores unsupported codes, even malformed ones', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        now: NOW,
        fetch: reply(successText('"USD":1,"EUR":0.92,"XAF":-5,"ZZZ":"x"')),
      })
      expect(snapshot.rates).toEqual({ USD: '1', EUR: '0.92' })
    })

    it('leaves out a supported code the provider omitted, rather than guessing', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        now: NOW,
        fetch: reply(successText('"USD":1,"EUR":0.92')),
      })
      expect(snapshot.rates.GBP).toBeUndefined()
    })

    it('keeps the provider’s digits, not a float’s', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        now: NOW,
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
        now: NOW,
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
        now: NOW,
        fetch: reply(text),
      })
      expect(snapshot.rates.EUR).toBe('0.9299')
    })
  })
  describe('timestamps', () => {
    it('accepts an old snapshot: policy reports it as stale', async () => {
      const later = new Date('2027-06-01T00:00:00Z')
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        now: later,
        fetch: reply(successText()),
      })
      expect(snapshot.nextUpdateAt).toEqual(new Date(NEXT * 1000))
    })

    it('accepts a next update exactly at the daily-plan cap, and small clock skew', async () => {
      const text = successText().replace(
        `"time_next_update_unix":${NEXT}`,
        `"time_next_update_unix":${LAST + MAX_UPDATE_INTERVAL_MS / 1000}`,
      )
      const skewedNow = new Date(LAST * 1000 - MAX_CLOCK_SKEW_MS)
      await expect(
        fetchLatestRates('USD', {
          apiKey: KEY,
          now: skewedNow,
          fetch: reply(text),
        }),
      ).resolves.toBeTruthy()
    })

    it('accepts a base rate spelled 1.0', async () => {
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        now: NOW,
        fetch: reply(successText('"USD":1.0,"EUR":0.92')),
      })
      expect(snapshot.rates.USD).toBe('1')
    })
  })

  describe('body reading', () => {
    /** A body that yields `chunk` on every pull, `limit` times (or forever). */
    function streamOf(chunk: string, limit = Infinity) {
      const bytes = new TextEncoder().encode(chunk)
      let pulls = 0
      const cancel = vi.fn()
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls++ >= limit) controller.close()
          else controller.enqueue(bytes)
        },
        cancel,
      })
      return { body, cancel, pulls: () => pulls }
    }

    it('cancels an endless body once it passes the limit, without buffering it', async () => {
      const stream = streamOf('x'.repeat(16 * 1024))
      const error = await failure(
        fetchLatestRates('USD', {
          apiKey: KEY,
          now: NOW,
          fetch: vi.fn(async () => new Response(stream.body)),
        }),
      )
      expect(error.code).toBe('INVALID_RESPONSE')
      expect(stream.cancel).toHaveBeenCalled()
      expect(stream.pulls()).toBeLessThan(10)
    })

    it('reads a body split across many chunks', async () => {
      const text = successText()
      const chunks = text.match(/.{1,7}/gs) ?? []
      let i = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (i < chunks.length)
            controller.enqueue(new TextEncoder().encode(chunks[i++]))
          else controller.close()
        },
      })
      const snapshot = await fetchLatestRates('USD', {
        apiKey: KEY,
        now: NOW,
        fetch: vi.fn(async () => new Response(body)),
      })
      expect(snapshot.rates.EUR).toBe('0.9299')
    })

    it('times out while the body is still arriving', async () => {
      const cancel = vi.fn()
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"result":'))
        }, // …and never closes
        cancel,
      })
      const error = await failure(
        fetchLatestRates('USD', {
          apiKey: KEY,
          now: NOW,
          timeoutMs: 20,
          fetch: vi.fn(async () => new Response(body)),
        }),
      )
      expect(error.code).toBe('PROVIDER_TIMEOUT')
      expect(cancel).toHaveBeenCalled()
    })

    it('rejects a body that is not valid UTF-8', async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]))
          controller.close()
        },
      })
      const error = await failure(
        fetchLatestRates('USD', {
          apiKey: KEY,
          now: NOW,
          fetch: vi.fn(async () => new Response(body)),
        }),
      )
      expect(error.code).toBe('INVALID_RESPONSE')
    })

    it('does not read a 5xx body at all', async () => {
      const stream = streamOf('x', 3)
      const error = await failure(
        fetchLatestRates('USD', {
          apiKey: KEY,
          now: NOW,
          fetch: vi.fn(async () => new Response(stream.body, { status: 503 })),
        }),
      )
      expect(error.code).toBe('PROVIDER_UNAVAILABLE')
      expect(stream.cancel).toHaveBeenCalled()
    })
  })

  it('fails closed when JSON.parse gives no source text (older runtimes)', async () => {
    const parse = JSON.parse
    vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) =>
      parse(
        text,
        reviver &&
          function (this: unknown, key: string, value: unknown) {
            return reviver.call(this, key, value) // no context argument
          },
      ),
    )
    const error = await failure(
      fetchLatestRates('USD', {
        apiKey: KEY,
        now: NOW,
        fetch: reply(successText()),
      }),
    )
    expect(error.code).toBe('INVALID_RESPONSE')
  })
})
