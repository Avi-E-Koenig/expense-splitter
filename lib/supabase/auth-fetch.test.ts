// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_ATTEMPT_TIMEOUT_MS,
  AUTH_REFRESH_BUDGET_MS,
  boundedAuthFetch,
  isSessionUpkeep,
} from './auth-fetch'

const A = 'https://ref.supabase.co/auth/v1'

describe('isSessionUpkeep: only the calls that keep a session alive', () => {
  it.each([
    ['POST', `${A}/token?grant_type=refresh_token`],
    ['GET', `${A}/user`],
    ['GET', `${A}/.well-known/jwks.json`],
  ])('%s %s is bounded', (method, url) => {
    expect(isSessionUpkeep(url, { method })).toBe(true)
  })

  it.each([
    ['POST', `${A}/token?grant_type=password`], // sign-in
    ['POST', `${A}/token?grant_type=pkce`], // code exchange
    ['POST', `${A}/token?grant_type=id_token`],
    ['POST', `${A}/signup`], // sign-up, anonymous sign-in
    ['POST', `${A}/verify`],
    ['POST', `${A}/otp`],
    ['POST', `${A}/recover`],
    ['PUT', `${A}/user`], // update user
    ['GET', `${A}/reauthenticate`],
    ['POST', `${A}/logout?scope=global`],
    ['POST', `${A}/user/identities/authorize`],
    ['GET', 'https://ref.supabase.co/rest/v1/groups'],
    ['POST', 'https://ref.supabase.co/rest/v1/rpc/token'],
  ])('%s %s keeps auth-js defaults', (method, url) => {
    expect(isSessionUpkeep(url, { method })).toBe(false)
  })

  it('reads the method and URL from a Request', () => {
    expect(isSessionUpkeep(new Request(`${A}/user`))).toBe(true)
    expect(isSessionUpkeep(new Request(`${A}/user`, { method: 'PUT' }))).toBe(
      false,
    )
  })
})

const REFRESH = `${A}/token?grant_type=refresh_token`
const post = { method: 'POST' }

/** A fetch that never answers until its signal aborts. */
const hang = vi.fn(
  (_: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      )
    }),
)

beforeEach(() => {
  vi.useFakeTimers()
  hang.mockClear()
})
afterEach(() => vi.useRealTimers())

/** Advance fake time in small steps until p settles. */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false
  void p.finally(() => (done = true))
  while (!done) await vi.advanceTimersByTimeAsync(10)
  return p
}

const bounded = (base: typeof fetch) => boundedAuthFetch(() => base)

describe('boundedAuthFetch', () => {
  it('passes an upkeep answer through untouched', async () => {
    const f = bounded(vi.fn(async () => Response.json({ access_token: 'x' })))
    const res = await f(REFRESH, post)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ access_token: 'x' })
  })

  it('a hung attempt is abandoned at 3 s as a network error (auth-js retries)', async () => {
    const f = bounded(hang)
    const p = f(REFRESH, post)
    const settled = expect(p).rejects.toThrow('aborted')
    await vi.advanceTimersByTimeAsync(AUTH_ATTEMPT_TIMEOUT_MS)
    await settled
  })

  it('the retry gets what is left of the budget, then a JSON 408', async () => {
    const f = bounded(hang)
    const first = expect(f(REFRESH, post)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(AUTH_ATTEMPT_TIMEOUT_MS)
    await first
    await vi.advanceTimersByTimeAsync(200) // auth-js backoff
    const second = f(REFRESH, post)
    await vi.advanceTimersByTimeAsync(
      AUTH_REFRESH_BUDGET_MS - AUTH_ATTEMPT_TIMEOUT_MS - 200,
    )
    const res = await second
    expect(res.status).toBe(408)
    expect(await res.json()).toMatchObject({ code: 'request_timeout' })
    // Budget spent: the next upkeep call doesn't reach Auth at all.
    const third = await f(`${A}/user`)
    expect(third.status).toBe(408)
    expect(hang).toHaveBeenCalledTimes(2)
  })

  it('5xx answers pass through within the budget (auth-js retries them)', async () => {
    const base = vi.fn(async () => new Response('down', { status: 503 }))
    const f = bounded(base)
    expect((await f(REFRESH, post)).status).toBe(503)
    await vi.advanceTimersByTimeAsync(AUTH_REFRESH_BUDGET_MS)
    expect((await f(REFRESH, post)).status).toBe(408)
    expect(base).toHaveBeenCalledTimes(1)
  })

  it('an answer from Auth resets the budget: a slow request still reaches Auth', async () => {
    const ok = () => Response.json({})
    const base = vi.fn(async () => ok())
    const f = bounded(base)
    expect((await f(REFRESH, post)).status).toBe(200)
    await vi.advanceTimersByTimeAsync(AUTH_REFRESH_BUDGET_MS * 3)
    expect((await f(`${A}/user`)).status).toBe(200)
    expect(base).toHaveBeenCalledTimes(2)
  })

  it('headers then a stalled body: abandoned in time, not counted as an answer', async () => {
    const base = vi.fn(async (_: RequestInfo | URL, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"access_'))
          init?.signal?.addEventListener('abort', () =>
            c.error(new DOMException('aborted', 'AbortError')),
          )
        },
      })
      return new Response(body, { status: 200 })
    })
    const f = bounded(base)
    const t0 = Date.now()
    // auth-js's loop: retry after its backoff until a final answer.
    let res: Response | null = null
    for (let n = 1; !res; n++) {
      res = await settle(f(REFRESH, post).catch(() => null))
      if (!res) await vi.advanceTimersByTimeAsync(200 * 2 ** (n - 1))
    }
    expect(res.status).toBe(408)
    expect(Date.now() - t0).toBeLessThanOrEqual(AUTH_REFRESH_BUDGET_MS)
    expect(base).toHaveBeenCalledTimes(2)
  })

  it('immediate network failures: 408 within the budget, sleeps included', async () => {
    const starts: number[] = []
    const t0 = Date.now()
    const f = bounded(
      vi.fn(async () => {
        starts.push(Date.now() - t0)
        throw new TypeError('fetch failed')
      }),
    )
    let res: Response | null = null
    for (let n = 1; !res; n++) {
      res = await f(REFRESH, post).catch(() => null)
      if (!res) await vi.advanceTimersByTimeAsync(200 * 2 ** (n - 1))
    }
    expect(res.status).toBe(408)
    // auth-js alone: 0/200/600/1400/3000, then 6200 before giving up.
    expect(starts).toEqual([0, 200, 600, 1400, 3000])
    expect(Date.now() - t0).toBe(3000)
  })

  it('a 200 with invalid JSON is no answer: the run goes on to a 408', async () => {
    const base = vi.fn(
      async () => new Response('<html>gateway</html>', { status: 200 }),
    )
    const f = bounded(base)
    let res: Response | null = null
    for (let n = 1; !res; n++) {
      res = await f(REFRESH, post).catch(() => null)
      if (!res) await vi.advanceTimersByTimeAsync(200 * 2 ** (n - 1))
    }
    expect(res.status).toBe(408)
    expect(base).toHaveBeenCalledTimes(5)
  })

  it.each([`${A}/token?grant_type=refresh_token`, `${A}/user`])(
    'repeated 204s from %s are no answer: the run goes on to a 408',
    async (url) => {
      const base = vi.fn(async () => new Response(null, { status: 204 }))
      const f = bounded(base)
      const init = url.includes('token') ? post : undefined
      let res: Response | null = null
      for (let n = 1; !res; n++) {
        res = await f(url, init).catch(() => null)
        if (!res) await vi.advanceTimersByTimeAsync(200 * 2 ** (n - 1))
      }
      expect(res.status).toBe(408)
      expect(base).toHaveBeenCalledTimes(5)
    },
  )

  it('control: sign-out answers 204 untouched (not upkeep)', async () => {
    const base = vi.fn(async () => new Response(null, { status: 204 }))
    const f = bounded(base)
    for (let i = 0; i < 3; i++) {
      const res = await f(`${A}/logout?scope=local`, post)
      expect(res.status).toBe(204)
      await vi.advanceTimersByTimeAsync(AUTH_REFRESH_BUDGET_MS)
    }
    expect(base).toHaveBeenCalledTimes(3)
  })

  it('a cancelled caller hears its cancellation even after the budget is spent', async () => {
    const f = bounded(vi.fn(async () => new Response('down', { status: 503 })))
    await f(REFRESH, post)
    await vi.advanceTimersByTimeAsync(AUTH_REFRESH_BUDGET_MS)
    expect((await f(REFRESH, post)).status).toBe(408)
    const c = new AbortController()
    c.abort()
    await expect(
      f(REFRESH, { ...post, signal: c.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it("the caller's own abort still aborts, as an error", async () => {
    const f = bounded(hang)
    const c = new AbortController()
    const p = f(REFRESH, { ...post, signal: c.signal })
    const settled = expect(p).rejects.toThrow('aborted')
    c.abort()
    await settled
  })

  it('a real network error with room left is passed on unchanged', async () => {
    const boom = new TypeError('fetch failed')
    const f = bounded(vi.fn(async () => Promise.reject(boom)))
    await expect(f(REFRESH, post)).rejects.toBe(boom)
  })

  it('calls a person starts are neither timed nor counted', async () => {
    const base = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('password')
        ? hang(input, init)
        : Promise.resolve(Response.json({ ok: 1 })),
    )
    const f = bounded(base as typeof fetch)
    let done = false
    void f(`${A}/token?grant_type=password`, post).finally(() => (done = true))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(done).toBe(false)
    // A minute of sign-in didn't spend the upkeep budget.
    expect(await (await f(REFRESH, post)).json()).toEqual({ ok: 1 })
  })
})
