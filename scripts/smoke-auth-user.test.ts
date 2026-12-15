// smoke-auth-user.mjs with the Supabase API mocked: delete needs CONFIRM,
// an exact UUID and a designated smoke account; lookups tell 404 apart from
// other failures; no message carries a secret.
import { describe, expect, it, vi, type Mock } from 'vitest'
import { SmokeError, run } from './smoke-auth-user.mjs'

const ref = 'prodref000000000000a'
const SECRET = 'sb_secret_FAKE555'
const env = {
  NEXT_PUBLIC_SUPABASE_URL: `https://${ref}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_FAKE444',
  SUPABASE_SECRET_KEY: SECRET,
}
const ID = '11111111-2222-4333-8444-555555555555'
type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<Response>>
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })

// A fake admin API holding one user; DELETE removes it.
function api(user: Record<string, unknown> | null, lookupStatus?: number) {
  let current = user
  return vi.fn(async (url: string, init: RequestInit = {}) => {
    if (init.method === 'DELETE') {
      current = null
      return json({})
    }
    if (lookupStatus) return json({ msg: SECRET }, lookupStatus)
    return current ? json(current) : json({ code: 404 }, 404)
  })
}

async function attempt(args: string[], fetch: FetchMock, opts = {}) {
  const lines: string[] = []
  let error: unknown
  try {
    await run(args, {
      env,
      ref,
      fetch,
      log: (l: string) => lines.push(l),
      ...opts,
    })
  } catch (e) {
    error = e
  }
  const message = error instanceof SmokeError ? error.message : ''
  expect(lines.join('\n') + message).not.toContain(SECRET)
  return { lines, message, error }
}
const deletes = (fetch: FetchMock) =>
  fetch.mock.calls.filter(
    ([, init]) => (init as RequestInit)?.method === 'DELETE',
  ).length

describe('smoke-auth-user delete', () => {
  it('refuses without CONFIRM=<ref> and makes no request', async () => {
    const fetch = api({ id: ID, user_metadata: { smoke: true } })
    const { message } = await attempt(['delete', ID], fetch, {
      confirm: 'wrongref',
    })
    expect(message).toMatch(/not confirmed: pass CONFIRM=prodref000000000000a/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('accepts only an exact UUID, not an email', async () => {
    const fetch = api(null)
    const { message } = await attempt(
      ['delete', 'someone@example.com'],
      fetch,
      { confirm: ref },
    )
    expect(message).toMatch(/^usage:/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a user that is not a designated smoke account', async () => {
    const fetch = api({ id: ID, email: 'real@example.com', user_metadata: {} })
    const { message } = await attempt(['delete', ID], fetch, { confirm: ref })
    expect(message).toBe(
      `user ${ID} is not a designated smoke account; nothing deleted`,
    )
    expect(deletes(fetch)).toBe(0)
  })

  it('deletes a smoke:true user and verifies the 404', async () => {
    const fetch = api({ id: ID, user_metadata: { smoke: true } })
    const { lines, error } = await attempt(['delete', ID], fetch, {
      confirm: ref,
    })
    expect(error).toBeUndefined()
    expect(deletes(fetch)).toBe(1)
    expect(lines).toEqual([`deleted ${ID}; GET now returns 404`])
  })

  it('deletes an address listed in SMOKE_EMAILS', async () => {
    const fetch = api({
      id: ID,
      email: 'Tester@Example.com',
      user_metadata: {},
    })
    const { error } = await attempt(['delete', ID], fetch, {
      confirm: ref,
      smokeEmails: ['tester@example.com'],
    })
    expect(error).toBeUndefined()
    expect(deletes(fetch)).toBe(1)
  })

  it('tells a missing user apart from a failed lookup', async () => {
    const missing = await attempt(['delete', ID], api(null), { confirm: ref })
    expect(missing.message).toBe(`no user ${ID}; nothing deleted`)
    const broken = await attempt(['delete', ID], api(null, 500), {
      confirm: ref,
    })
    expect(broken.message).toBe('user lookup: HTTP 500; nothing deleted')
  })

  it('refuses redirects and reports them without detail', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('error')
      throw new TypeError(`redirect with ${SECRET}`)
    })
    const { message } = await attempt(['delete', ID], fetch, { confirm: ref })
    expect(message).toBe('request failed (network error, timeout or redirect)')
  })
})

describe('smoke-auth-user signup', () => {
  it('marks the user as a smoke account', async () => {
    const fetch = vi.fn(async () => json({ id: ID }))
    const { lines } = await attempt(['signup', 'owner@avi-koenig.dev'], fetch)
    const body = JSON.parse(
      (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string,
    )
    expect(body.data).toEqual({ smoke: true })
    expect(lines[0]).toBe(
      `sign-up OK: user ${ID}, confirmation sent to owner@avi-koenig.dev`,
    )
  })

  it('prints only a validated error code', async () => {
    const captcha = await attempt(
      ['signup', 'a@b.c'],
      vi.fn(async () => json({ error_code: 'captcha_failed' }, 400)),
    )
    expect(captcha.message).toBe('sign-up: HTTP 400 captcha_failed')
    const odd = await attempt(
      ['signup', 'a@b.c'],
      vi.fn(async () => json({ error_code: SECRET }, 400)),
    )
    expect(odd.message).toBe('sign-up: HTTP 400')
  })

  it('refuses a wrong production URL before any request', async () => {
    const fetch: FetchMock = vi.fn()
    let error: unknown
    try {
      await run(['signup', 'a@b.c'], {
        env: { ...env, NEXT_PUBLIC_SUPABASE_URL: 'https://evil.example' },
        ref,
        fetch,
        log: () => {},
      })
    } catch (e) {
      error = e
    }
    expect((error as Error).message).toBe(
      'NEXT_PUBLIC_SUPABASE_URL is not the production API URL',
    )
    expect(fetch).not.toHaveBeenCalled()
  })
})
