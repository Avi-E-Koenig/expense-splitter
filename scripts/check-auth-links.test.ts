// check-auth-links.mjs with Auth's verify endpoint mocked: a forged
// redirect_to falls back to the site, the allow-listed callback is kept,
// HTTPS sites send HSTS, and the project must be a known target.
import { describe, expect, it, vi } from 'vitest'
import { LinkCheckError, checkAuthLinks } from './check-auth-links.mjs'

const targets = { production: 'prodref', staging: 'stagingref' }
const SITE = 'https://split.example'
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

// A fake hosted Auth: verify redirects to redirect_to when allowed, else
// to the site URL, always with an error fragment (the token is bogus).
function auth({
  site = SITE,
  allowed = [`${SITE}/auth/callback`],
  hsts = 'max-age=63072000',
} = {}) {
  return vi.fn<Fetch>(async (input) => {
    const u = new URL(input)
    if (u.pathname === '/auth/v1/verify') {
      const to = u.searchParams.get('redirect_to') ?? ''
      const base = allowed.includes(to) ? to : `${site}/`
      return new Response(null, {
        status: 303,
        headers: { location: `${base}#error=access_denied&sb=` },
      })
    }
    return new Response('ok', {
      headers: hsts ? { 'strict-transport-security': hsts } : {},
    })
  })
}

const run = (fetch: unknown, over = {}) =>
  checkAuthLinks({
    target: 'production',
    site: SITE,
    targets,
    fetch: fetch as typeof globalThis.fetch,
    ...over,
  })

async function failure(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  )
  expect(e).toBeInstanceOf(LinkCheckError)
  return (e as Error).message
}

describe('checkAuthLinks', () => {
  it('passes a correctly configured project, without an API key', async () => {
    const fetch = auth()
    const lines = await run(fetch)
    expect(lines).toEqual([
      'forged redirect_to falls back to the site',
      'allow-listed callback kept',
      'HSTS max-age=63072000',
    ])
    const verify = fetch.mock.calls.find(([u]) => u.includes('/verify'))!
    expect(verify[0]).toMatch(/^https:\/\/prodref\.supabase\.co\/auth\/v1\//)
    expect(verify[1]?.headers).toBeUndefined()
    expect(verify[1]?.redirect).toBe('manual')
  })

  it('fails when a forged redirect_to is followed', async () => {
    const fetch = auth({
      allowed: [`${SITE}/auth/callback`, 'https://evil.example/'],
    })
    expect(await failure(run(fetch))).toMatch(/forged redirect_to/)
  })

  it('fails when the site URL is another origin', async () => {
    const fetch = auth({ site: 'http://localhost:3000' })
    expect(await failure(run(fetch))).toMatch(/forged redirect_to/)
  })

  it('fails when the callback is not allow-listed', async () => {
    expect(await failure(run(auth({ allowed: [] })))).toMatch(/callback/)
  })

  it('fails on a short or missing HSTS header', async () => {
    expect(await failure(run(auth({ hsts: 'max-age=300' })))).toMatch(/HSTS/)
    expect(await failure(run(auth({ hsts: '' })))).toMatch(/HSTS/)
  })

  it('skips HSTS for an http site (the CI candidate)', async () => {
    const site = 'http://localhost:3100'
    const fetch = auth({ site, allowed: [`${site}/auth/callback`], hsts: '' })
    expect(await run(fetch, { target: 'staging', site })).toEqual([
      'forged redirect_to falls back to the site',
      'allow-listed callback kept',
    ])
    expect(fetch.mock.calls[0][0]).toMatch(/^https:\/\/stagingref\./)
  })

  it('refuses an unknown target or a site with a path', async () => {
    await failure(run(auth(), { target: 'dev' }))
    await failure(run(auth(), { site: `${SITE}/x` }))
  })

  it('fails on a non-redirect answer', async () => {
    const fetch = vi.fn<Fetch>(async () => new Response('', { status: 500 }))
    expect(await failure(run(fetch))).toMatch(/HTTP 500/)
  })
})
