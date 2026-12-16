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

const bounded = (base: typeof fetch) => boundedAuthFetch(() => base)

describe('boundedAuthFetch', () => {
  it('passes an upkeep answer through untouched', async () => {
    const ok = Response.json({ access_token: 'x' })
    const f = bounded(vi.fn(async () => ok))
    expect(await f(REFRESH, post)).toBe(ok)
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

  it("the caller's own abort still aborts, as an error", async () => {
    const f = bounded(hang)
    const c = new AbortController()
    const p = f(REFRESH, { ...post, signal: c.signal })
    const settled = expect(p).rejects.toThrow('aborted')
    c.abort()
    await settled
  })

  it('a real network error is passed on unchanged', async () => {
    const boom = new TypeError('fetch failed')
    const f = bounded(vi.fn(async () => Promise.reject(boom)))
    await expect(f(REFRESH, post)).rejects.toBe(boom)
  })

  it('calls a person starts are neither timed nor counted', async () => {
    const ok = Response.json({})
    const base = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('password')
        ? hang(input, init)
        : Promise.resolve(ok),
    )
    const f = bounded(base as typeof fetch)
    let done = false
    void f(`${A}/token?grant_type=password`, post).finally(() => (done = true))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(done).toBe(false)
    // A minute of sign-in didn't spend the upkeep budget.
    expect(await f(REFRESH, post)).toBe(ok)
  })
})
