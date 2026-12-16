// hosted-admin.mjs with the Auth admin API mocked: staging and a secret key
// only; links only for e2e+…@example.com addresses; cleanup deletes this
// run's user and stale e2e+ users, nothing else, and GET-verifies each
// delete; no message carries the key.
import { describe, expect, it, vi } from 'vitest'
import { HostedError, hostedAdmin, runCli } from './hosted-admin.mjs'

const stagingRef = 'stagingref0000000000'
const url = `https://${stagingRef}.supabase.co`
const KEY = 'sb_secret_FAKE777'
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const HOUR = 3_600_000
const NOW = Date.parse('2026-12-16T12:00:00Z')

type User = { id: string; email: string; created_at: string }

// A fake admin API over a user list; DELETE removes a user.
function api(
  users: User[],
  opts: { linkBody?: unknown; status?: number } = {},
) {
  const store = new Map(users.map((u) => [u.id, u]))
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const u = new URL(input)
    if (opts.status) return json({ msg: KEY }, opts.status)
    if (u.pathname === '/auth/v1/admin/generate_link') {
      const body = JSON.parse(String(init.body))
      return json(
        opts.linkBody ?? {
          id: ID(9),
          email: body.email,
          hashed_token: `hash-${body.type}`,
        },
      )
    }
    if (u.pathname === '/auth/v1/admin/users') {
      const page = Number(u.searchParams.get('page'))
      const per = Number(u.searchParams.get('per_page'))
      const all = [...store.values()]
      return json({ users: all.slice((page - 1) * per, page * per) })
    }
    const id = u.pathname.split('/').pop()!
    if (init.method === 'DELETE') {
      store.delete(id)
      return json({})
    }
    return store.has(id) ? json(store.get(id)) : json({ code: 404 }, 404)
  })
  return { fetch, store }
}

// The mocks take string URLs only; the helper never passes anything else.
const asFetch = (f: unknown) => f as typeof globalThis.fetch
const admin = (fetch: unknown, over = {}) =>
  hostedAdmin({ url, key: KEY, stagingRef, fetch: asFetch(fetch), ...over })

async function failure(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  )
  expect(e).toBeInstanceOf(HostedError)
  expect(String((e as Error).message)).not.toContain(KEY)
  return (e as Error).message
}

describe('hostedAdmin guards', () => {
  it('refuses any project but staging', () => {
    expect(() =>
      admin(vi.fn(), { url: 'https://prodref000000000000.supabase.co' }),
    ).toThrow(/not staging/)
  })

  it('refuses a key that is not a secret key, without echoing it', () => {
    let msg = ''
    try {
      admin(vi.fn(), { key: 'sb_publishable_FAKE' })
    } catch (e) {
      msg = (e as Error).message
    }
    expect(msg).toMatch(/not a secret key/)
    expect(msg).not.toContain('FAKE')
  })

  it('makes links only for e2e+…@example.com addresses', async () => {
    const { fetch } = api([])
    const a = admin(fetch)
    await failure(a.signupLink('someone@gmail.com', 'pw-123456789'))
    await failure(a.recoveryLink('e2e+x@gmail.com'))
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('links', () => {
  it('signupLink returns the user id and token hash, sending the secret key', async () => {
    const { fetch } = api([])
    const link = await admin(fetch).signupLink(
      'e2e+r1-1@example.com',
      'pw-123456789',
    )
    expect(link).toEqual({ userId: ID(9), tokenHash: 'hash-signup' })
    const [, init] = fetch.mock.calls[0]
    expect(new Headers(init!.headers).get('apikey')).toBe(KEY)
    expect(JSON.parse(String(init!.body))).toEqual({
      type: 'signup',
      email: 'e2e+r1-1@example.com',
      password: 'pw-123456789',
    })
  })

  it('accepts the token under properties (older response shape)', async () => {
    const { fetch } = api([], {
      linkBody: { user: { id: ID(9) }, properties: { hashed_token: 'h' } },
    })
    expect(await admin(fetch).recoveryLink('e2e+r1-1@example.com')).toBe('h')
  })

  it('fails with the status only, never the body', async () => {
    const { fetch } = api([], { status: 403 })
    const msg = await failure(admin(fetch).recoveryLink('e2e+r1-1@example.com'))
    expect(msg).toBe('generate_link recovery: HTTP 403')
  })

  it('fails when no token comes back', async () => {
    const { fetch } = api([], { linkBody: { id: ID(9) } })
    await failure(admin(fetch).recoveryLink('e2e+r1-1@example.com'))
  })
})

describe('cleanup', () => {
  const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString()
  const users: User[] = [
    { id: ID(1), email: 'e2e+r5-1@example.com', created_at: at(0) }, // this run
    { id: ID(2), email: 'e2e+r4-1@example.com', created_at: at(0.5) }, // a run in flight
    { id: ID(3), email: 'e2e+r3-1@example.com', created_at: at(2) }, // stale
    { id: ID(4), email: 'avi@example.com', created_at: at(48) }, // not a test user
    { id: ID(5), email: 'e2e+r2-1@gmail.com', created_at: at(48) }, // wrong domain
    { id: ID(6), email: 'xe2e+r1@example.com', created_at: at(48) },
  ]

  it("deletes this run's user and stale e2e+ users only, each GET-verified", async () => {
    const { fetch, store } = api(users)
    const deleted = await admin(fetch).cleanup({
      email: 'e2e+r5-1@example.com',
      now: NOW,
    })
    expect(deleted.sort()).toEqual([ID(1), ID(3)])
    expect([...store.keys()].sort()).toEqual([ID(2), ID(4), ID(5), ID(6)])
    const gets = fetch.mock.calls.filter(
      ([u, i]) => /users\/[0-9a-f-]{36}$/.test(u) && !i?.method,
    )
    expect(gets.map(([u]) => u.split('/').pop()).sort()).toEqual([ID(1), ID(3)])
  })

  it('pages through the user list', async () => {
    const many = Array.from({ length: 205 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      email: `e2e+old${i}@example.com`,
      created_at: at(5),
    }))
    const { fetch, store } = api(many)
    expect(await admin(fetch).cleanup({ now: NOW })).toHaveLength(205)
    expect(store.size).toBe(0)
  })

  it('refuses a cleanup email outside the test pattern', async () => {
    const { fetch } = api(users)
    await failure(admin(fetch).cleanup({ email: 'avi@example.com', now: NOW }))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fails when a deleted user still answers', async () => {
    const { fetch } = api(users)
    fetch.mockImplementation(async (input: string, init: RequestInit = {}) => {
      if (input.includes('/admin/users?')) return json({ users: [users[2]] })
      return init.method === 'DELETE' ? json({}) : json(users[2])
    })
    expect(await failure(admin(fetch).cleanup({ now: NOW }))).toMatch(
      /still answers HTTP 200/,
    )
  })
})

describe('runCli', () => {
  it('cleanup reads the key from the env and prints ids only', async () => {
    const { fetch } = api(users_())
    const lines: string[] = []
    await runCli(['cleanup', 'e2e+r5-1@example.com'], {
      env: { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SECRET_KEY: KEY },
      stagingRef,
      fetch: asFetch(fetch),
      log: (l: string) => lines.push(l),
      now: NOW,
    })
    expect(lines.join('\n')).not.toContain(KEY)
    expect(lines).toEqual([`deleted ${ID(1)}`, 'cleanup: 1 user(s) deleted'])
  })

  it('refuses an unknown command', async () => {
    await failure(
      runCli(['delete-all'], {
        env: { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SECRET_KEY: KEY },
        stagingRef,
        fetch: asFetch(vi.fn()),
        log: () => {},
        now: NOW,
      }),
    )
  })
})

function users_(): User[] {
  return [
    {
      id: ID(1),
      email: 'e2e+r5-1@example.com',
      created_at: new Date(NOW).toISOString(),
    },
  ]
}
