// The refresher's request handling (docs/fx.md §4, "Route" tests): the
// real provider client with a stubbed fetch, and a fake RPC that records
// every call. No test touches the network or a database (the DB side is
// test/db/fx-refresh*.test.ts).
import { FxError } from './errors'
import { fetchLatestRates } from './provider'
import {
  LEASE_SECONDS,
  bearerMatches,
  failureCode,
  handleRefresh,
  type RefreshDeps,
  type Rpc,
} from './refresher'

const SECRET = 'a'.repeat(64)
const KEY = 'FAKEkey12345'
const TOKEN = '6f1c2a4e-1b2c-4d3e-8f90-0123456789ab'
const LAST = 1797292801 // 2026-12-15T00:00:01Z
const NEXT = 1797379201
const NOW = new Date('2026-12-15T12:00:00Z')

const answer = (rates = '"USD":1,"EUR":0.9299,"JPY":161.7623') =>
  `{"result":"success","time_last_update_unix":${LAST},"time_next_update_unix":${NEXT},"base_code":"USD","conversion_rates":{${rates}}}`

type Call = { name: string; args: Record<string, unknown> }

/** A fake supabase-js rpc: answers by RPC name, records every call. */
function fakeRpc(
  answers: Partial<
    Record<string, { data: unknown; error: { message?: unknown } | null }>
  > = {},
) {
  const calls: Call[] = []
  const rpc: Rpc = async (name, args) => {
    calls.push({ name, args })
    return (
      answers[name] ??
      {
        fx_claim_refresh: { data: TOKEN, error: null },
        fx_apply_snapshot: {
          data: { snapshot_id: '7', quotes: 2 },
          error: null,
        },
        fx_record_failure: { data: null, error: null },
      }[name] ?? { data: null, error: { message: 'unknown rpc' } }
    )
  }
  return { rpc, calls }
}

function deps(
  over: Partial<RefreshDeps> & {
    fetch?: typeof fetch
    answers?: Parameters<typeof fakeRpc>[0]
  } = {},
) {
  const { rpc, calls } = fakeRpc(over.answers)
  const lines: string[] = []
  const makeRpc = vi.fn(() => rpc)
  const fetchStub =
    over.fetch ?? vi.fn(async () => new Response(answer(), { status: 200 }))
  const d: RefreshDeps = {
    env: {
      CRON_SECRET: SECRET,
      CURRENCY_API_KEY: KEY,
      SUPABASE_SECRET_KEY: 'sb_secret_x',
    },
    live: true,
    hasAdminConfig: () => true,
    rpc: makeRpc,
    fetchRates: () =>
      fetchLatestRates('USD', {
        apiKey: d.env.CURRENCY_API_KEY,
        fetch: fetchStub,
        now: NOW,
      }),
    log: (line) => lines.push(line),
    ...over,
  }
  return { d, calls, lines, makeRpc, fetchStub }
}

const authorised = { authorization: `Bearer ${SECRET}`, check: false }

describe('the secret', () => {
  it('no CRON_SECRET: 503, nothing called (fails closed)', async () => {
    const { d, makeRpc, fetchStub } = deps()
    d.env = { ...d.env, CRON_SECRET: '' }
    for (const authorization of [null, 'Bearer ', `Bearer ${SECRET}`]) {
      expect(await handleRefresh({ authorization, check: false }, d)).toEqual({
        status: 503,
        body: { result: 'not-configured' },
      })
    }
    expect(makeRpc).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it.each([
    ['no header', null],
    ['a wrong secret', `Bearer ${'b'.repeat(64)}`],
    ['the secret without Bearer', SECRET],
    ['lowercase bearer', `bearer ${SECRET}`],
    ['a prefix of the secret', `Bearer ${SECRET.slice(0, 63)}`],
    ['the secret plus a byte', `Bearer ${SECRET}a`],
    ['a trailing space', `Bearer ${SECRET} `],
    ['Basic auth', `Basic ${SECRET}`],
  ])('%s: 401, nothing called', async (_, authorization) => {
    const { d, makeRpc, fetchStub } = deps()
    expect(await handleRefresh({ authorization, check: false }, d)).toEqual({
      status: 401,
      body: { result: 'unauthorized' },
    })
    expect(makeRpc).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('compares fixed-length digests, whatever length was sent', async () => {
    // timingSafeEqual throws on unequal lengths: comparing the raw strings
    // would throw (or leak the length) here instead of answering false.
    expect(bearerMatches('x', SECRET)).toBe(false)
    expect(bearerMatches('x'.repeat(10_000), SECRET)).toBe(false)
    expect(bearerMatches({ toString: () => `Bearer ${SECRET}` }, SECRET)).toBe(
      false,
    )
    expect(bearerMatches(`Bearer ${SECRET}`, SECRET)).toBe(true)
  })
})

describe('check mode (?check=1)', () => {
  it('all present: 204, no claim, no provider call', async () => {
    const { d, makeRpc, fetchStub } = deps()
    expect(
      await handleRefresh(
        { authorization: `Bearer ${SECRET}`, check: true },
        d,
      ),
    ).toEqual({ status: 204, body: null })
    expect(makeRpc).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('works while the launch switch is off', async () => {
    const { d } = deps({ live: false })
    expect(
      (
        await handleRefresh(
          { authorization: `Bearer ${SECRET}`, check: true },
          d,
        )
      ).status,
    ).toBe(204)
  })

  it('names what is missing (names only), with 503', async () => {
    const { d, makeRpc } = deps({ hasAdminConfig: () => false })
    d.env = { ...d.env, CURRENCY_API_KEY: undefined }
    expect(
      await handleRefresh(
        { authorization: `Bearer ${SECRET}`, check: true },
        d,
      ),
    ).toEqual({
      status: 503,
      body: {
        result: 'not-configured',
        missing: ['CURRENCY_API_KEY', 'SUPABASE_SECRET_KEY'],
      },
    })
    expect(makeRpc).not.toHaveBeenCalled()
  })

  it('still needs the secret', async () => {
    const { d } = deps()
    expect(
      (await handleRefresh({ authorization: null, check: true }, d)).status,
    ).toBe(401)
  })
})

describe('a run', () => {
  it('launch switch off: 503 disabled, no claim', async () => {
    const { d, makeRpc, fetchStub } = deps({ live: false })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 503,
      body: { result: 'disabled' },
    })
    expect(makeRpc).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it('no secret-key config: 503, no claim', async () => {
    const { d, makeRpc } = deps({ hasAdminConfig: () => false })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 503,
      body: { result: 'not-configured', missing: ['SUPABASE_SECRET_KEY'] },
    })
    expect(makeRpc).not.toHaveBeenCalled()
  })

  it('claims, fetches with Bearer auth, applies the snapshot', async () => {
    const { d, calls, fetchStub, lines } = deps()
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 200,
      body: { result: 'refreshed', quotes: 2 },
    })
    expect(calls).toEqual([
      { name: 'fx_claim_refresh', args: { p_lease_seconds: LEASE_SECONDS } },
      {
        name: 'fx_apply_snapshot',
        args: {
          p_token: TOKEN,
          p_provider_updated_at: '2026-12-15T00:00:01.000Z',
          p_next_update_at: '2026-12-16T00:00:01.000Z',
          p_rates: { USD: '1', EUR: '0.9299', JPY: '161.7623' },
        },
      },
    ])
    const [url, init] = vi.mocked(fetchStub).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).not.toContain(KEY)
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
    expect(lines).toEqual(['fx-refresh: refreshed 2 quotes'])
  })

  it('a NULL claim: 200 skipped, no provider call', async () => {
    const { d, calls, fetchStub } = deps({
      answers: { fx_claim_refresh: { data: null, error: null } },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 200,
      body: { result: 'skipped' },
    })
    expect(calls.map((c) => c.name)).toEqual(['fx_claim_refresh'])
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it.each([
    ['an error', { data: null, error: { message: 'boom' } }],
    ['a non-uuid token', { data: 'not-a-token', error: null }],
    ['a number', { data: 42, error: null }],
  ])('a claim that answers %s: 500, no provider call', async (_, claim) => {
    const { d, calls, fetchStub } = deps({
      answers: { fx_claim_refresh: claim },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 500,
      body: { result: 'error', step: 'claim' },
    })
    expect(calls).toHaveLength(1)
    expect(fetchStub).not.toHaveBeenCalled()
  })
})

describe('failures', () => {
  const failedWith = async (
    fetchImpl: typeof fetch,
    env: Record<string, string | undefined> = {},
    breakerUntil: string | null = null,
  ) => {
    const { d, calls, lines } = deps({
      fetch: fetchImpl,
      answers: {
        fx_record_failure: { data: breakerUntil, error: null },
      },
    })
    d.env = { ...d.env, ...env }
    const res = await handleRefresh(authorised, d)
    return { res, calls, lines }
  }
  const status = (text: string, code: number) =>
    vi.fn(async () => new Response(text, { status: code }))

  it.each([
    ['quota-reached', 429],
    ['invalid-key', 403],
    ['inactive-account', 403],
  ])(
    'provider %s: recorded as such (the DB opens the breaker)',
    async (type, code) => {
      const { res, calls } = await failedWith(
        status(`{"result":"error","error-type":"${type}"}`, code),
        {},
        '2026-12-16T12:00:00+00:00',
      )
      expect(res).toEqual({
        status: 502,
        body: { result: 'failed', code: type, breaker: true },
      })
      expect(calls.at(-1)).toEqual({
        name: 'fx_record_failure',
        args: { p_token: TOKEN, p_code: type },
      })
    },
  )

  it.each([
    ['missing', undefined, 'MISSING_KEY'],
    ['malformed', 'abc def', 'INVALID_KEY_FORMAT'],
    ['a header injection', `${KEY}\r\nx-evil: 1`, 'INVALID_KEY_FORMAT'],
  ])('a %s key: recorded as %s, no request sent', async (_, key, code) => {
    const fetchImpl = vi.fn(async () => new Response(answer()))
    const { res, calls } = await failedWith(
      fetchImpl,
      { CURRENCY_API_KEY: key },
      '2026-12-16T12:00:00+00:00',
    )
    expect(res.body).toEqual({ result: 'failed', code, breaker: true })
    expect(calls.at(-1)?.args).toEqual({ p_token: TOKEN, p_code: code })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([
    ['an outage (5xx)', status('down', 503), 'PROVIDER_UNAVAILABLE'],
    [
      'a network error',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      }),
      'PROVIDER_UNAVAILABLE',
    ],
    [
      'a refused redirect',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        // What fetch does with redirect: 'error' on a 3xx.
        expect(init?.redirect).toBe('error')
        throw new TypeError('unexpected redirect')
      }),
      'PROVIDER_UNAVAILABLE',
    ],
    [
      'a timeout',
      vi.fn(async () => {
        throw new DOMException('timed out', 'TimeoutError')
      }),
      'PROVIDER_TIMEOUT',
    ],
    [
      'an invalid answer',
      status('{"result":"success"}', 200),
      'INVALID_RESPONSE',
    ],
    [
      'a tampered rate',
      status(answer('"USD":1,"EUR":-0.9'), 200),
      'INVALID_RESPONSE',
    ],
    [
      'another provider error',
      status('{"result":"error","error-type":"unsupported-code"}', 404),
      'unsupported-code',
    ],
  ])('%s: transient, recorded as %s', async (_, fetchImpl, code) => {
    const { res, calls } = await failedWith(fetchImpl as typeof fetch)
    expect(res).toEqual({
      status: 502,
      body: { result: 'failed', code, breaker: false },
    })
    expect(calls.map((c) => c.name)).toEqual([
      'fx_claim_refresh',
      'fx_record_failure',
    ])
    expect(calls[1]?.args).toEqual({ p_token: TOKEN, p_code: code })
  })

  it.each([
    'SNAPSHOT_NOT_NEWER',
    'SNAPSHOT_IN_FUTURE',
    'INVALID_TIMES',
    'INVALID_RATES',
    'INVALID_RATE',
    'NO_RATES',
  ])('a snapshot refused with %s: 502, recorded by name', async (message) => {
    const { d, calls } = deps({
      answers: { fx_apply_snapshot: { data: null, error: { message } } },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 502,
      body: { result: 'failed', code: message, breaker: false },
    })
    expect(calls.at(-1)).toEqual({
      name: 'fx_record_failure',
      args: { p_token: TOKEN, p_code: message },
    })
  })

  it.each([
    ['another message', 'permission denied for function fx_apply_snapshot'],
    ['no message', undefined],
    ['a non-string message', { text: 'x' }],
  ])(
    'an unexpected apply error (%s): recorded as APPLY_FAILED, 500 step apply',
    async (_, message) => {
      const { d, calls, lines } = deps({
        answers: { fx_apply_snapshot: { data: null, error: { message } } },
      })
      expect(await handleRefresh(authorised, d)).toEqual({
        status: 500,
        body: { result: 'error', step: 'apply' },
      })
      expect(calls.at(-1)).toEqual({
        name: 'fx_record_failure',
        args: { p_token: TOKEN, p_code: 'APPLY_FAILED' },
      })
      expect(lines.join('\n')).not.toContain('permission denied')
    },
  )

  it('an unexpected apply error whose recording fails: 500 step record', async () => {
    const { d } = deps({
      answers: {
        fx_apply_snapshot: { data: null, error: { message: 'boom' } },
        fx_record_failure: { data: null, error: { message: 'x' } },
      },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 500,
      body: { result: 'error', step: 'record' },
    })
  })

  it('a lease lost before apply: 409, nothing recorded', async () => {
    const { d, calls } = deps({
      answers: {
        fx_apply_snapshot: { data: null, error: { message: 'LEASE_NOT_HELD' } },
      },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 409,
      body: { result: 'lease-lost' },
    })
    expect(calls.map((c) => c.name)).not.toContain('fx_record_failure')
  })

  it('a lease lost before recording: 409', async () => {
    const { d } = deps({
      fetch: status('down', 500),
      answers: {
        fx_record_failure: { data: null, error: { message: 'LEASE_NOT_HELD' } },
      },
    })
    expect((await handleRefresh(authorised, d)).status).toBe(409)
  })

  it('recording itself fails: 500', async () => {
    const { d } = deps({
      fetch: status('down', 500),
      answers: { fx_record_failure: { data: null, error: { message: 'x' } } },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 500,
      body: { result: 'error', step: 'record' },
    })
  })

  it('an apply answer of the wrong shape: 500', async () => {
    const { d } = deps({
      answers: { fx_apply_snapshot: { data: { quotes: '2' }, error: null } },
    })
    expect(await handleRefresh(authorised, d)).toEqual({
      status: 500,
      body: { result: 'error', step: 'apply' },
    })
  })

  it('no key or secret in any body, log line or recorded code', async () => {
    const leaky = [
      status(`{"result":"error","error-type":"${KEY}"}`, 403),
      status(`<html>${KEY}</html>`, 500),
      vi.fn(async () => {
        throw new TypeError(`fetch failed: Bearer ${KEY}`)
      }),
      status(answer(`"USD":1,"EUR":"${KEY}"`), 200),
    ]
    for (const fetchImpl of leaky) {
      const { res, calls, lines } = await failedWith(fetchImpl as typeof fetch)
      const seen = JSON.stringify([res, calls.map((c) => c.args.p_code), lines])
      expect(seen).not.toContain(KEY)
      expect(seen).not.toContain(SECRET)
    }
  })
})

describe('failureCode', () => {
  it.each([
    [new FxError('PROVIDER_REJECTED', 'quota-reached'), 'quota-reached'],
    [new FxError('PROVIDER_REJECTED', 'http-429'), 'PROVIDER_REJECTED'],
    [new FxError('PROVIDER_REJECTED'), 'PROVIDER_REJECTED'],
    [new FxError('PROVIDER_TIMEOUT'), 'PROVIDER_TIMEOUT'],
    [new Error(`boom ${KEY}`), 'UNEXPECTED'],
    ['a string', 'UNEXPECTED'],
    [null, 'UNEXPECTED'],
  ])('%s → %s', (error, code) => {
    expect(failureCode(error)).toBe(code)
  })

  it('every code fits the DB rule (^[A-Za-z0-9_-]{1,40}$)', () => {
    for (const code of [
      'quota-reached',
      'invalid-key',
      'inactive-account',
      'unsupported-code',
      'malformed-request',
      'MISSING_KEY',
      'INVALID_KEY_FORMAT',
      'PROVIDER_TIMEOUT',
      'PROVIDER_UNAVAILABLE',
      'PROVIDER_REJECTED',
      'INVALID_RESPONSE',
      'UNEXPECTED',
      'APPLY_FAILED',
    ]) {
      expect(code).toMatch(/^[A-Za-z0-9_-]{1,40}$/)
    }
  })
})
