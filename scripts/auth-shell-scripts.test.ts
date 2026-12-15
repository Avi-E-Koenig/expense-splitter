// configure-prod-auth.sh and check-prod-auth.sh against a stub `curl` that
// is first on PATH: it answers only the routes a test declares and fails
// loudly on anything else, so no test can reach the network. Covers failed
// preflights, confirmation, non-2xx statuses and malformed responses. Fake
// secrets must never reach the output, nor curl's command line.
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const PROD = 'xzgnpsbtdyifmckzbkjz'
const API = `https://api.supabase.com/v1/projects/${PROD}/config/auth`
const PROD_URL = `https://${PROD}.supabase.co`
const SECRETS = [
  'FAKE-smtp-password-333',
  'FAKE-google-secret-222',
  '0x4FAKEturnstile111',
  'FAKE-token-444',
]
const good = {
  SMTP_HOST: 'smtp.forwardemail.net',
  SMTP_PORT: '465',
  SMTP_USER: 'noreply@avi-koenig.dev',
  SMTP_PASSWORD: SECRETS[0],
  GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com',
  GOOGLE_OAUTH_CLIENT_SECRET: SECRETS[1],
  TURNSTILE_SECRET_KEY: SECRETS[2],
}

// The stub: routes come from STUB_ROUTES ({"METHOD URL": {status, body}}),
// every call is logged to STUB_LOG, an unknown route exits 99.
const STUB = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
let method, out, wout, fail = false, url, data
const valued = new Set(['-X', '-H', '-o', '-w', '--data', '--data-binary', '--max-time', '--max-redirs'])
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (valued.has(a)) {
    const v = args[++i]
    if (a === '-X') method = v
    else if (a === '-o') out = v
    else if (a === '-w') wout = v
    else if (a === '--data' || a === '--data-binary') data = v
  } else if (/^-[a-zA-Z]+$/.test(a)) {
    if (a.includes('f')) fail = true
  } else if (/^https?:/.test(a)) url = a
}
method ??= data === undefined ? 'GET' : 'POST'
const stdin = data === '@-' ? fs.readFileSync(0, 'utf8') : ''
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ method, url, args, stdin }) + '\\n')
const route = JSON.parse(process.env.STUB_ROUTES || '{}')[method + ' ' + url]
if (!route) {
  process.stderr.write('stub curl: unexpected ' + method + ' ' + url + '\\n')
  process.exit(99)
}
const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body ?? {})
if (out) fs.writeFileSync(out, body)
else if (fail && route.status >= 400) process.exit(22)
else process.stdout.write(body)
if (wout) process.stdout.write(String(route.status))
`

type Route = { status: number; body?: unknown }
type Call = { method: string; url: string; args: string[]; stdin: string }

// A throwaway HOME with a fake CLI token, a chmod-600 env file and the stub.
function sandbox(entries: Record<string, string> = good) {
  const home = mkdtempSync(join(tmpdir(), 'auth-scripts-'))
  mkdirSync(join(home, '.supabase'))
  writeFileSync(join(home, '.supabase/access-token'), SECRETS[3])
  const envFile = join(home, 'env')
  writeFileSync(
    envFile,
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(''),
  )
  chmodSync(envFile, 0o600)
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin/curl'), STUB)
  chmodSync(join(home, 'bin/curl'), 0o755)
  return { home, envFile }
}

function runScript(
  script: string,
  args: string[],
  home: string,
  env: Record<string, string> = {},
  routes: Record<string, Route> = {},
  cwd?: string,
) {
  const log = join(home, 'curl.log')
  const r = spawnSync('bash', [resolve(script), ...args], {
    cwd,
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH ?? ''}`,
      HOME: home,
      STUB_LOG: log,
      STUB_ROUTES: JSON.stringify(routes),
      ...env,
    } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    input: '',
  })
  const out = r.stdout + r.stderr
  const calls: Call[] = existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : []
  for (const s of SECRETS) {
    expect(out).not.toContain(s)
    for (const c of calls) expect(c.args.join(' ')).not.toContain(s)
  }
  expect(out).not.toContain('stub curl: unexpected')
  return { status: r.status, out, calls }
}

const configure = (
  batch: string,
  routes: Record<string, Route> = {},
  {
    entries = good,
    confirm = PROD,
  }: { entries?: Record<string, string>; confirm?: string } = {},
) => {
  const { home, envFile } = sandbox(entries)
  return runScript(
    'scripts/configure-prod-auth.sh',
    [batch, envFile],
    home,
    confirm ? { CONFIRM: confirm } : {},
    routes,
  )
}

// What production returns after batch A: plain fields plus opaque digests.
const appliedA = {
  site_url: 'https://split.avi-koenig.dev',
  uri_allow_list: 'https://split.avi-koenig.dev/auth/callback',
  smtp_host: 'smtp.forwardemail.net',
  smtp_port: '465',
  smtp_admin_email: 'noreply@avi-koenig.dev',
  smtp_sender_name: 'Expense Splitter',
  smtp_user: 'noreply@avi-koenig.dev',
  smtp_pass: 'a'.repeat(64),
}

describe('configure-prod-auth.sh', () => {
  it('fails the preflight on a wrong SMTP host and calls nothing', () => {
    const { status, out, calls } = configure(
      'A',
      {},
      { entries: { ...good, SMTP_HOST: 'smtp.evil.example' } },
    )
    expect(status).toBe(1)
    expect(out).toContain('SMTP_HOST is not smtp.forwardemail.net')
    expect(out).not.toContain('Preflight OK')
    expect(calls).toEqual([])
  })

  it('fails the preflight on a test-key Turnstile secret', () => {
    const { status, out, calls } = configure(
      'C',
      {},
      {
        entries: {
          ...good,
          TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
        },
      },
    )
    expect(status).toBe(1)
    expect(out).toContain('TURNSTILE_SECRET_KEY is not a live Turnstile secret')
    expect(calls).toEqual([])
  })

  it('refuses an env file that is not chmod 600', () => {
    const { home, envFile } = sandbox()
    chmodSync(envFile, 0o644)
    const { status, out, calls } = runScript(
      'scripts/configure-prod-auth.sh',
      ['B', envFile],
      home,
    )
    expect(status).toBe(1)
    expect(out).toContain('must be chmod 600')
    expect(calls).toEqual([])
  })

  it.each(['A', 'B', 'C', 'D'])(
    'batch %s stops without CONFIRM=<ref>',
    (batch) => {
      const { status, out, calls } = configure(batch, {}, { confirm: '' })
      expect(status).toBe(1)
      expect(out).toContain('Preflight OK')
      expect(out).toContain('not confirmed; nothing changed')
      expect(calls).toEqual([])
    },
  )

  it('stops on a CONFIRM for the wrong project', () => {
    const { status, out, calls } = configure(
      'A',
      {},
      { confirm: 'yzpbphrkwbdfpdheoold' },
    )
    expect(status).toBe(1)
    expect(out).toContain('not confirmed; nothing changed')
    expect(calls).toEqual([])
  })

  it('applies batch A: secrets go through stdin, output is names and match states only', () => {
    const { status, out, calls } = configure('A', {
      [`PATCH ${API}`]: { status: 200, body: { smtp_pass: SECRETS[0] } },
      [`GET ${API}`]: { status: 200, body: appliedA },
    })
    expect(status).toBe(0)
    expect(out).toContain('Batch applied and verified.')
    expect(calls.map((c) => c.method)).toEqual(['PATCH', 'GET'])
    expect(JSON.parse(calls[0].stdin).smtp_pass).toBe(SECRETS[0])
    expect(out).toMatch(/OK {3}site_url\n/)
    expect(out).toContain('smtp_pass HASHED')
    // No value is printed after the preflight, not even plain ones.
    const verify = out.slice(out.indexOf('OK   site_url'))
    expect(verify).not.toContain('split.avi-koenig.dev')
    expect(verify).not.toContain('Expense Splitter')
  })

  it('applies batch D: the repo templates, their subjects and the rate', () => {
    const template = (n: string) =>
      readFileSync(`supabase/templates/${n}.html`, 'utf8')
    const applied = {
      mailer_subjects_confirmation: 'Confirm your email address',
      mailer_templates_confirmation_content: template('confirmation'),
      mailer_subjects_recovery: 'Reset your password',
      mailer_templates_recovery_content: template('recovery'),
      mailer_subjects_email_change: 'Confirm your new email address',
      mailer_templates_email_change_content: template('email_change'),
      rate_limit_email_sent: 30,
    }
    // Batch D needs no env entries.
    const { status, out, calls } = configure(
      'D',
      {
        [`PATCH ${API}`]: { status: 200 },
        [`GET ${API}`]: { status: 200, body: applied },
      },
      { entries: {} },
    )
    expect(status).toBe(0)
    expect(JSON.parse(calls[0].stdin)).toEqual(applied)
    expect(out).toContain('OK   mailer_templates_recovery_content')
    expect(out).toContain('Batch applied and verified.')
  })

  it.each([
    ['a Supabase verify link', '{{ .ConfirmationURL }}'],
    [
      'the wrong type',
      '{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&amp;type=signup',
    ],
  ])('batch D refuses a recovery template with %s', (_, href) => {
    // A copy of the repo files the script reads, with one template changed.
    const root = mkdtempSync(join(tmpdir(), 'auth-templates-'))
    cpSync('supabase/targets.json', join(root, 'supabase/targets.json'))
    cpSync('supabase/templates', join(root, 'supabase/templates'), {
      recursive: true,
    })
    const file = join(root, 'supabase/templates/recovery.html')
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(/href="[^"]*"/, `href="${href}"`),
    )
    const { home, envFile } = sandbox({})
    const { status, out, calls } = runScript(
      'scripts/configure-prod-auth.sh',
      ['D', envFile],
      home,
      { CONFIRM: PROD },
      {},
      root,
    )
    expect(status).toBe(1)
    expect(out).toContain(
      'supabase/templates/recovery.html must have exactly one link',
    )
    expect(calls).toEqual([])
  })

  it('reports a mismatch without the value', () => {
    const { status, out } = configure('A', {
      [`PATCH ${API}`]: { status: 200 },
      [`GET ${API}`]: {
        status: 200,
        body: { ...appliedA, site_url: 'https://evil.example' },
      },
    })
    expect(status).toBe(1)
    expect(out).toContain('DIFF site_url (differs from the expected value)')
    expect(out).not.toContain('evil.example')
  })

  it('stops on a failed PATCH without verifying or echoing the body', () => {
    const { status, out, calls } = configure('B', {
      [`PATCH ${API}`]: { status: 500, body: `error near ${SECRETS[1]}` },
    })
    expect(status).toBe(1)
    expect(out).toContain('PATCH failed (HTTP 500)')
    expect(calls.map((c) => c.method)).toEqual(['PATCH'])
  })

  it('stops on a non-2xx GET', () => {
    const { status, out } = configure('C', {
      [`PATCH ${API}`]: { status: 200 },
      [`GET ${API}`]: { status: 503, body: { message: SECRETS[2] } },
    })
    expect(status).toBe(1)
    expect(out).toContain('GET failed (HTTP 503)')
  })

  it('hides a malformed GET body', () => {
    const { status, out } = configure('C', {
      [`PATCH ${API}`]: { status: 200 },
      [`GET ${API}`]: { status: 200, body: `<html>${SECRETS[2]}</html>` },
    })
    expect(status).toBe(1)
    expect(out).toContain('GET returned a malformed response (hidden)')
  })
})

describe('check-prod-auth.sh', () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_FAKE',
  }
  const settings = {
    disable_signup: false,
    mailer_autoconfirm: false,
    external: { email: true, google: true, anonymous_users: true },
  }
  const check = (
    routes: Record<string, Route>,
    overrides: Record<string, string> = {},
  ) =>
    runScript(
      'scripts/check-prod-auth.sh',
      [],
      sandbox().home,
      { ...env, ...overrides },
      routes,
    )

  it('refuses a URL that is not production before any call', () => {
    const { status, out, calls } = check(
      {},
      { NEXT_PUBLIC_SUPABASE_URL: 'https://evil.example' },
    )
    expect(status).toBe(1)
    expect(out).toContain(
      "NEXT_PUBLIC_SUPABASE_URL is not production's API URL",
    )
    expect(calls).toEqual([])
  })

  it('refuses a key that is not a publishable key', () => {
    const { status, out, calls } = check(
      {},
      { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: SECRETS[3] },
    )
    expect(status).toBe(1)
    expect(out).toContain('is not a publishable key')
    expect(calls).toEqual([])
  })

  it('passes when CAPTCHA rejects both token-less probes', () => {
    const { status, out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: { status: 200, body: settings },
      [`POST ${PROD_URL}/auth/v1/signup`]: {
        status: 400,
        body: { error_code: 'captcha_failed' },
      },
    })
    expect(status).toBe(0)
    expect(out).toContain('prod auth: OK')
  })

  it('fails on a probe that succeeds, printing "other" instead of the body', () => {
    const { status, out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: { status: 200, body: settings },
      [`POST ${PROD_URL}/auth/v1/signup`]: {
        status: 200,
        body: { access_token: SECRETS[3] },
      },
    })
    expect(status).toBe(1)
    expect(out).toContain(
      'anonymous sign-in without a token gave HTTP 200 other, expected 400 captcha_failed',
    )
  })

  it('prints an unknown error code as "other"', () => {
    const { out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: { status: 200, body: settings },
      [`POST ${PROD_URL}/auth/v1/signup`]: {
        status: 429,
        body: { error_code: SECRETS[0] },
      },
    })
    expect(out).toContain('gave HTTP 429 other')
  })

  it('reports a malformed probe response as such', () => {
    const { out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: { status: 200, body: settings },
      [`POST ${PROD_URL}/auth/v1/signup`]: {
        status: 502,
        body: `<html>${SECRETS[1]}</html>`,
      },
    })
    expect(out).toContain('gave HTTP 502 malformed')
  })

  it('fails on a non-2xx settings response', () => {
    const { status, out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: { status: 500 },
    })
    expect(status).toBe(1)
    expect(out).toContain('settings endpoint unreachable')
  })

  it('fails on a malformed settings response', () => {
    const { status, out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: {
        status: 200,
        body: `not json ${SECRETS[2]}`,
      },
    })
    expect(status).toBe(1)
    expect(out).toContain('settings response is malformed')
  })

  it('names each setting that is off', () => {
    const { status, out } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: {
        status: 200,
        body: {
          ...settings,
          external: { email: true, google: false, anonymous_users: true },
        },
      },
      [`POST ${PROD_URL}/auth/v1/signup`]: {
        status: 400,
        body: { error_code: 'captcha_failed' },
      },
    })
    expect(status).toBe(1)
    expect(out).toContain('prod auth: FAIL: Google OAuth is off')
  })
})
