// hosted-admin.mjs with the Auth admin API mocked: a distinct staging ref
// and a secret key only; links only for e2e+rel-…@example.com, each user
// marked app_metadata.acceptance; cleanup deletes this run's user and
// marked users only, GET-verifying each delete; no message carries the key.
import { describe, expect, it, vi } from 'vitest'
import { HostedError, hostedAdmin, runCli } from './hosted-admin.mjs'

const targets = {
  production: 'prodref0000000000000',
  staging: 'stagingref0000000000',
}
const url = `https://${targets.staging}.supabase.co`
const KEY = 'sb_secret_FAKE777'
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })
const ID = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const HOUR = 3_600_000
const NOW = Date.parse('2026-12-16T12:00:00Z')
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString()

type User = {
  id: string
  email: string
  created_at: string
  app_metadata?: Record<string, unknown>
}
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

// A fake admin API over a user list: generate_link adds a user, PUT merges
// app_metadata, DELETE removes.
function api(
  users: User[],
  opts: { linkBody?: unknown; status?: number; markStatus?: number } = {},
) {
  const store = new Map(users.map((u) => [u.id, u]))
  const fetch = vi.fn<Fetch>(async (input, init = {}) => {
    const u = new URL(input)
    if (opts.status) return json({ msg: KEY }, opts.status)
    if (u.pathname === '/auth/v1/admin/generate_link') {
      const body = JSON.parse(String(init.body))
      store.set(ID(9), { id: ID(9), email: body.email, created_at: at(0) })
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
    if (init.method === 'PUT') {
      if (opts.markStatus) return json({}, opts.markStatus)
      const user = store.get(id)!
      const { app_metadata } = JSON.parse(String(init.body))
      store.set(id, {
        ...user,
        app_metadata: { ...user.app_metadata, ...app_metadata },
      })
      return json(store.get(id))
    }
    if (init.method === 'DELETE') {
      store.delete(id)
      return json({})
    }
    return store.has(id) ? json(store.get(id)) : json({ code: 404 }, 404)
  })
  return { fetch, store }
}

const asFetch = (f: unknown) => f as typeof globalThis.fetch
const admin = (fetch: unknown, over = {}) =>
  hostedAdmin({ url, key: KEY, targets, fetch: asFetch(fetch), ...over })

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
      admin(vi.fn(), { url: `https://${targets.production}.supabase.co` }),
    ).toThrow(/not staging/)
  })

  it('refuses when staging is missing, malformed or the production ref', () => {
    for (const bad of [
      { production: targets.production },
      { staging: 'short', production: targets.production },
      { staging: targets.staging, production: targets.staging },
    ])
      expect(() => admin(vi.fn(), { targets: bad })).toThrow(/distinct staging/)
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

  it('makes links only for e2e+rel-…@example.com addresses', async () => {
    const { fetch } = api([])
    const a = admin(fetch)
    await failure(a.signupLink('someone@gmail.com', 'pw-123456789'))
    await failure(a.signupLink('e2e+fixture@example.com', 'pw-123456789'))
    await failure(a.recoveryLink('e2e+rel-x@gmail.com'))
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('links', () => {
  it('signupLink returns the id and token hash and marks the user', async () => {
    const { fetch, store } = api([])
    const link = await admin(fetch).signupLink(
      'e2e+rel-r1-1@example.com',
      'pw-123456789',
    )
    expect(link).toEqual({ userId: ID(9), tokenHash: 'hash-signup' })
    const [, init] = fetch.mock.calls[0]
    expect(new Headers(init!.headers).get('apikey')).toBe(KEY)
    expect(JSON.parse(String(init!.body))).toEqual({
      type: 'signup',
      email: 'e2e+rel-r1-1@example.com',
      password: 'pw-123456789',
    })
    expect(store.get(ID(9))?.app_metadata).toEqual({ acceptance: true })
  })

  it('fails when the marker cannot be set (cleanup still finds the address)', async () => {
    const { fetch } = api([], { markStatus: 500 })
    expect(
      await failure(
        admin(fetch).signupLink('e2e+rel-r1-1@example.com', 'pw-123456789'),
      ),
    ).toBe('acceptance marker: HTTP 500')
  })

  it('accepts the token under properties (older response shape)', async () => {
    const { fetch } = api([], {
      linkBody: { user: { id: ID(9) }, properties: { hashed_token: 'h' } },
    })
    expect(await admin(fetch).recoveryLink('e2e+rel-r1-1@example.com')).toBe(
      'h',
    )
  })

  it('fails with the status only, never the body', async () => {
    const { fetch } = api([], { status: 403 })
    const msg = await failure(
      admin(fetch).recoveryLink('e2e+rel-r1-1@example.com'),
    )
    expect(msg).toBe('generate_link recovery: HTTP 403')
  })

  it('fails when no token comes back', async () => {
    const { fetch } = api([], { linkBody: { id: ID(9) } })
    await failure(admin(fetch).recoveryLink('e2e+rel-r1-1@example.com'))
  })
})

describe('cleanup', () => {
  const marked = { acceptance: true }
  const user = (
    n: number,
    email: string,
    hoursAgo: number,
    app_metadata?: Record<string, unknown>,
  ): User => ({ id: ID(n), email, created_at: at(hoursAgo), app_metadata })
  const users: User[] = [
    user(1, 'e2e+rel-r5-1@example.com', 0), // this run's (marker not needed)
    user(2, 'e2e+rel-r4-1@example.com', 0.5, marked), // a run in flight
    user(3, 'e2e+rel-r3-1@example.com', 2, marked), // stale, marked
    user(4, 'e2e+rel-fixture@example.com', 48), // same prefix, no marker
    user(5, 'e2e+other@example.com', 48, marked), // not a release address
    user(6, 'avi@example.com', 48, marked),
    user(7, 'e2e+rel-r2-1@example.com', 48, { acceptance: 'true' }), // not boolean
  ]

  it("deletes this run's user and stale marked users only, each GET-verified", async () => {
    const { fetch, store } = api(users)
    const deleted = await admin(fetch).cleanup({
      email: 'e2e+rel-r5-1@example.com',
      now: NOW,
    })
    expect(deleted.sort()).toEqual([ID(1), ID(3)])
    expect([...store.keys()].sort()).toEqual([
      ID(2),
      ID(4),
      ID(5),
      ID(6),
      ID(7),
    ])
    const gets = fetch.mock.calls.filter(
      ([u, i]) => /users\/[0-9a-f-]{36}$/.test(u) && !i?.method,
    )
    expect(gets.map(([u]) => u.split('/').pop()).sort()).toEqual([ID(1), ID(3)])
  })

  it('allMarked takes fresh marked users too, never unmarked ones', async () => {
    const { fetch, store } = api(users)
    const deleted = await admin(fetch).cleanup({ allMarked: true, now: NOW })
    expect(deleted.sort()).toEqual([ID(2), ID(3)])
    expect(store.has(ID(1))).toBe(true)
  })

  it('pages through the user list', async () => {
    const many = Array.from({ length: 205 }, (_, i) =>
      user(100 + i, `e2e+rel-old${i}@example.com`, 5, marked),
    )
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
    fetch.mockImplementation(async (input, init = {}) => {
      if (input.includes('/admin/users?')) return json({ users: [users[2]] })
      return init.method === 'DELETE' ? json({}) : json(users[2])
    })
    expect(await failure(admin(fetch).cleanup({ now: NOW }))).toMatch(
      /still answers HTTP 200/,
    )
  })
})

describe('runCli', () => {
  const deps = (fetch: unknown, lines: string[] = []) => ({
    env: { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SECRET_KEY: KEY },
    targets,
    fetch: asFetch(fetch),
    log: (l: string) => {
      lines.push(l)
    },
    now: NOW,
  })

  it('cleanup <email> prints ids only', async () => {
    const { fetch } = api([
      { id: ID(1), email: 'e2e+rel-r5-1@example.com', created_at: at(0) },
    ])
    const lines: string[] = []
    await runCli(['cleanup', 'e2e+rel-r5-1@example.com'], deps(fetch, lines))
    expect(lines.join('\n')).not.toContain(KEY)
    expect(lines).toEqual([`deleted ${ID(1)}`, 'cleanup: 1 user(s) deleted'])
  })

  it('cleanup --all-marked removes a fresh orphan without its address', async () => {
    const { fetch, store } = api([
      {
        id: ID(1),
        email: 'e2e+rel-r5-1@example.com',
        created_at: at(0),
        app_metadata: { acceptance: true },
      },
    ])
    await runCli(['cleanup', '--all-marked'], deps(fetch))
    expect(store.size).toBe(0)
  })

  it('refuses an unknown command or a bare cleanup', async () => {
    await failure(runCli(['delete-all'], deps(vi.fn())))
    await failure(runCli(['cleanup'], deps(vi.fn())))
  })
})
