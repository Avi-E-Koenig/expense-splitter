// configure-staging-auth.mjs with the Management API mocked: staging only,
// a preflight without CONFIRM writes nothing, apply backs up before the
// PATCH and GET-verifies after, rollback restores only a valid backup, and
// the access token never appears in output.
import { describe, expect, it, vi } from 'vitest'
import { ConfigError, WANT, run } from './configure-staging-auth.mjs'

const targets = {
  production: 'prodref0000000000000',
  staging: 'stagref0000000000000',
}
const TOKEN = 'sbp_FAKE_TOKEN_123'
const BEFORE = {
  site_url: 'http://localhost:3000',
  uri_allow_list: '',
  password_min_length: 6,
  disable_signup: true,
  smtp_pass: 'SECRET_SMTP',
}
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

function api(
  start: Record<string, unknown> = BEFORE,
  { ignorePatch = false } = {},
) {
  let config = { ...start }
  const fetch = vi.fn<Fetch>(async (_url, init = {}) => {
    if (init.method === 'PATCH') {
      if (!ignorePatch) config = { ...config, ...JSON.parse(String(init.body)) }
      return new Response(JSON.stringify(config))
    }
    return new Response(JSON.stringify(config))
  })
  return { fetch, config: () => config }
}

async function go(
  args: string[],
  fetch: Fetch,
  { confirm, backup }: { confirm?: string; backup?: string } = {},
) {
  const lines: string[] = []
  const written: Record<string, string> = {}
  let error: unknown
  try {
    await run(args, {
      targets,
      token: TOKEN,
      fetch,
      log: (l: string) => lines.push(l),
      confirm,
      backupPath: backup,
      readBackup: (p: string) => written[p] ?? backups[p],
      writeBackup: (p: string, data: string) => {
        written[p] = data
      },
      backupDir: '/cfg',
      now: new Date('2026-12-16T10:00:00Z'),
    })
  } catch (e) {
    error = e
  }
  const out = lines.join('\n') + String((error as Error)?.message ?? '')
  expect(out).not.toContain(TOKEN)
  expect(out).not.toContain('SECRET_SMTP')
  return { lines, written, error: error as Error | undefined }
}
const backups: Record<string, string> = {}

describe('configure-staging-auth', () => {
  it('targets staging through the Management API with the token', async () => {
    const { fetch } = api()
    await go(['verify'], fetch)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(
      'https://api.supabase.com/v1/projects/stagref0000000000000/config/auth',
    )
    expect(new Headers(init?.headers).get('authorization')).toBe(
      `Bearer ${TOKEN}`,
    )
  })

  it('refuses when staging and production are the same ref', async () => {
    const { fetch } = api()
    let error: unknown
    try {
      await run(['verify'], {
        targets: { production: 'samesame', staging: 'samesame' },
        token: TOKEN,
        fetch,
        log: () => {},
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ConfigError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('verify reports each field and fails while any differs', async () => {
    const { fetch } = api()
    const { lines, error } = await go(['verify'], fetch)
    expect(error?.message).toMatch(/3 setting\(s\) differ/)
    expect(lines).toContain('DIFF password_min_length: 6 (want 8)')
    expect(lines).toContain('OK disable_signup: true')
  })

  it('apply without CONFIRM is a preflight: one GET, no write', async () => {
    const { fetch } = api()
    const { written, error } = await go(['apply'], fetch)
    expect(error?.message).toMatch(/CONFIRM=stagref0000000000000/)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(Object.keys(written)).toEqual([])
  })

  it('apply backs up the three fields, patches only them, then verifies', async () => {
    const { fetch, config } = api()
    const { written, lines, error } = await go(['apply'], fetch, {
      confirm: 'stagref0000000000000',
    })
    expect(error).toBeUndefined()
    const [path] = Object.keys(written)
    expect(path).toBe('/cfg/staging-auth-backup-2026-12-16T10-00-00Z.json')
    expect(JSON.parse(written[path])).toEqual({
      site_url: 'http://localhost:3000',
      uri_allow_list: '',
      password_min_length: 6,
    })
    const patch = fetch.mock.calls.find(([, i]) => i?.method === 'PATCH')!
    expect(JSON.parse(String(patch[1]!.body))).toEqual(WANT)
    expect(config()).toMatchObject({ ...WANT, disable_signup: true })
    expect(lines.at(-1)).toMatch(/verified/)
  })

  it('apply fails when the GET after the PATCH does not match', async () => {
    const { fetch } = api(BEFORE, { ignorePatch: true })
    const { error } = await go(['apply'], fetch, {
      confirm: 'stagref0000000000000',
    })
    expect(error?.message).toMatch(/differ/)
  })

  it('apply refuses to run while public sign-up is on', async () => {
    const { fetch } = api({ ...BEFORE, disable_signup: false })
    const { error } = await go(['apply'], fetch, {
      confirm: 'stagref0000000000000',
    })
    expect(error?.message).toMatch(/sign-up is on/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rollback restores a valid backup and refuses anything else', async () => {
    backups['/ok.json'] = JSON.stringify({
      site_url: 'http://localhost:3000',
      uri_allow_list: '',
      password_min_length: 6,
    })
    backups['/bad.json'] = JSON.stringify({ site_url: 'x', smtp_pass: 'y' })
    const { fetch, config } = api({ ...BEFORE, ...WANT })
    const bad = await go(['rollback'], fetch, {
      confirm: 'stagref0000000000000',
      backup: '/bad.json',
    })
    expect(bad.error?.message).toMatch(/not a backup/)
    expect(fetch).not.toHaveBeenCalled()
    const ok = await go(['rollback'], fetch, {
      confirm: 'stagref0000000000000',
      backup: '/ok.json',
    })
    expect(ok.error).toBeUndefined()
    expect(config()).toMatchObject({
      password_min_length: 6,
      site_url: 'http://localhost:3000',
    })
  })

  it('reports an API failure by status only', async () => {
    const fetch = vi.fn<Fetch>(
      async () =>
        new Response(JSON.stringify({ message: TOKEN }), { status: 401 }),
    )
    const { error } = await go(['verify'], fetch)
    expect(error?.message).toBe('GET config: HTTP 401')
  })
})
