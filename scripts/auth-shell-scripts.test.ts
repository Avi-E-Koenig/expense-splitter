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
  readdirSync,
  statSync,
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

// The stub: routes come from the file STUB_ROUTES names ({"METHOD URL":
// {status, body}}; a file, so a large body fits),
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
// The request body: stdin (@-) or a named file (@path), as curl reads it.
const stdin = data === '@-' ? fs.readFileSync(0, 'utf8')
  : data?.startsWith('@') ? fs.readFileSync(data.slice(1), 'utf8') : ''
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ method, url, args, stdin }) + '\\n')
// What this child inherited: the lower-case (internal) names and the size.
if (process.env.STUB_ENV_LOG) fs.appendFileSync(process.env.STUB_ENV_LOG, JSON.stringify({
  names: Object.keys(process.env).filter((k) => /^[a-z][a-z_]*$/.test(k)), // not bash's _
  bytes: Object.entries(process.env).reduce((n, [k, v]) => n + k.length + v.length + 2, 0),
}) + '\\n')
// A route may list several responses: the nth call gets the nth (the last
// repeats), counted from the log, which already holds this call.
let route = JSON.parse(fs.readFileSync(process.env.STUB_ROUTES, 'utf8'))[method + ' ' + url]
if (Array.isArray(route)) {
  const seen = fs.readFileSync(process.env.STUB_LOG, 'utf8').trim().split('\\n')
    .map((l) => JSON.parse(l)).filter((c) => c.method === method && c.url === url).length
  route = route[Math.min(seen, route.length) - 1]
}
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

type Response = { status: number; body?: unknown }
type Route = Response | Response[]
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
  const routesFile = join(home, 'routes.json')
  writeFileSync(routesFile, JSON.stringify(routes))
  const r = spawnSync('bash', [resolve(script), ...args], {
    cwd,
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH ?? ''}`,
      HOME: home,
      STUB_LOG: log,
      STUB_ROUTES: routesFile,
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

  describe('batch D', () => {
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
      password_min_length: 8,
      security_update_password_require_reauthentication: true,
    }
    // What A and C left in production, which D checks first.
    const settled = {
      site_url: 'https://split.avi-koenig.dev',
      mailer_autoconfirm: false,
      mailer_secure_email_change_enabled: true,
      security_captcha_enabled: true,
      security_captcha_provider: 'turnstile',
      security_captcha_secret: 'b'.repeat(64),
    }
    // Production before D: every field set (D refuses nulls by default).
    const previous = {
      ...Object.fromEntries(
        Object.keys(applied)
          .slice(0, 6)
          .map((k) => [k, `old ${k}`]),
      ),
      rate_limit_email_sent: 2,
      password_min_length: 6,
      security_update_password_require_reauthentication: false,
    }
    const TEMPLATE_KEYS = Object.keys(applied).slice(0, 6)
    const pick = (o: Record<string, unknown>, keys: string[]) =>
      Object.fromEntries(keys.map((k) => [k, o[k]]))
    const backups = (home: string) =>
      readdirSync(home).filter((f) => f.startsWith('auth-backup-D-'))

    // Batch D needs no env entries. `home` reuses a sandbox across runs.
    const run = (
      batch: string,
      routes: Record<string, Route>,
      env: Record<string, string> = { CONFIRM: PROD },
      home = sandbox({}).home,
    ) => ({
      home,
      ...runScript(
        'scripts/configure-prod-auth.sh',
        [batch, join(home, 'env')],
        home,
        env,
        routes,
      ),
    })
    const writeBackup = (home: string, content: unknown) => {
      const file = join(home, 'auth-backup-D-x.json')
      writeFileSync(file, JSON.stringify(content))
      chmodSync(file, 0o600)
      return file
    }
    const applyRoutes = {
      [`GET ${API}`]: [
        { status: 200, body: { ...settled, ...previous } },
        { status: 200, body: { ...settled, ...applied } },
      ],
      [`PATCH ${API}`]: { status: 200 },
    }

    it('checks A and C, backs up, then applies and verifies', () => {
      const { status, out, calls, home } = run('D', applyRoutes)
      expect(status).toBe(0)
      expect(calls.map((c) => c.method)).toEqual(['GET', 'PATCH', 'GET'])
      expect(JSON.parse(calls[1].stdin)).toEqual(applied)
      expect(out).toContain('OK   mailer_autoconfirm (precondition)')
      expect(out).toContain('OK   mailer_templates_recovery_content')
      expect(out).toContain('Batch applied and verified.')

      const saved = /Previous values saved to (\S+)/.exec(out)?.[1]
      expect(saved?.startsWith(home)).toBe(true)
      expect(statSync(saved!).mode & 0o777).toBe(0o600)
      // Exactly D's nine fields, values as read (nulls included): no
      // secret, no precondition.
      expect(JSON.parse(readFileSync(saved!, 'utf8'))).toEqual(previous)
      expect(out).toContain(
        `BACKUP=${saved} CONFIRM=${PROD} scripts/configure-prod-auth.sh D-rollback-templates`,
      )
      expect(out).toContain(
        `BACKUP=${saved} ALLOW_SECURITY_DOWNGRADE=1 CONFIRM=${PROD} scripts/configure-prod-auth.sh D-rollback`,
      )
    })

    it('a second run keeps the first backup (a new file each time)', () => {
      const first = run('D', applyRoutes)
      const saved = /Previous values saved to (\S+)/.exec(first.out)![1]
      // The stub's GETs continue from the first run: production now has
      // D's values, which the second backup records.
      const second = run('D', applyRoutes, { CONFIRM: PROD }, first.home)
      expect(second.status).toBe(0)
      const again = /Previous values saved to (\S+)/.exec(second.out)![1]
      expect(again).not.toBe(saved)
      expect(backups(first.home)).toHaveLength(2)
      // The pre-D recovery point is untouched.
      expect(JSON.parse(readFileSync(saved, 'utf8'))).toEqual(previous)
      expect(JSON.parse(readFileSync(again, 'utf8'))).toEqual(applied)
    })

    it.each([
      ['email confirmation off', { mailer_autoconfirm: true }],
      ['CAPTCHA off', { security_captcha_enabled: false }],
      [
        'single email-change confirmation',
        { mailer_secure_email_change_enabled: false },
      ],
      ['another site URL', { site_url: 'https://evil.example' }],
    ])('stops before any change with %s', (_, change) => {
      const { status, out, calls, home } = run('D', {
        [`GET ${API}`]: {
          status: 200,
          body: { ...settled, ...previous, ...change },
        },
      })
      expect(status).toBe(1)
      expect(out).toContain(
        'production is not as batch D expects; nothing changed',
      )
      expect(out).not.toContain('evil.example')
      expect(calls.map((c) => c.method)).toEqual(['GET'])
      expect(backups(home)).toEqual([])
    })

    it.each([
      ['a missing field', 'password_min_length', undefined],
      ['a missing template', 'mailer_templates_recovery_content', undefined],
      ['a string limit', 'rate_limit_email_sent', '30'],
      ['a fractional minimum', 'password_min_length', 6.5],
      [
        'a non-boolean switch',
        'security_update_password_require_reauthentication',
        'yes',
      ],
      ['a numeric subject', 'mailer_subjects_recovery', 1],
    ])('stops before any change when the GET has %s', (_, key, value) => {
      const current: Record<string, unknown> = { ...settled, ...previous }
      if (value === undefined) delete current[key]
      else current[key] = value
      const { status, out, calls, home } = run('D', {
        [`GET ${API}`]: { status: 200, body: current },
      })
      expect(status).toBe(1)
      expect(out).toContain(`MISSING OR INVALID ${key}`)
      expect(out).toContain('did not return every batch D field')
      expect(calls.map((c) => c.method)).toEqual(['GET'])
      expect(backups(home)).toEqual([])
    })

    it('ignores an inherited BACKUP_FILE: it checks the GET it just made', () => {
      // A valid backup named by a stray environment variable must not stand
      // in for production's response, which here lacks a field.
      const { home } = sandbox({})
      const stray = writeBackup(home, previous)
      const current: Record<string, unknown> = { ...settled, ...previous }
      delete current.password_min_length
      const { status, out, calls } = run(
        'D',
        { [`GET ${API}`]: { status: 200, body: current } },
        { CONFIRM: PROD, BACKUP_FILE: stray },
        home,
      )
      expect(status).toBe(1)
      expect(out).toContain('MISSING OR INVALID password_min_length')
      expect(calls.map((c) => c.method)).toEqual(['GET'])
    })

    it('a rollback reads BACKUP, never an inherited BACKUP_FILE', () => {
      const { home } = sandbox({})
      const backup = writeBackup(home, previous)
      const stray = join(home, 'stray.json')
      writeFileSync(
        stray,
        JSON.stringify({ ...previous, mailer_subjects_recovery: 'STRAY' }),
      )
      chmodSync(stray, 0o600)
      const { status, calls } = run(
        'D-rollback-templates',
        {
          [`PATCH ${API}`]: { status: 200 },
          [`GET ${API}`]: {
            status: 200,
            body: { ...applied, ...pick(previous, TEMPLATE_KEYS) },
          },
        },
        { CONFIRM: PROD, BACKUP: backup, BACKUP_FILE: stray },
        home,
      )
      expect(status).toBe(0)
      expect(JSON.parse(calls[0].stdin)).toEqual(pick(previous, TEMPLATE_KEYS))
    })

    it('every Management API call runs curl with -q first (no ~/.curlrc)', () => {
      const { calls } = run('D', applyRoutes)
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) expect(call.args[0]).toBe('-q')
    })

    it('an unset (null) field stops D before any write, unless ALLOW_NULL_BACKUP=1', () => {
      const unset = { ...previous, mailer_subjects_recovery: null }
      const routes = {
        [`GET ${API}`]: [
          { status: 200, body: { ...settled, ...unset } },
          { status: 200, body: { ...settled, ...applied } },
        ],
        [`PATCH ${API}`]: { status: 200 },
      }
      const refused = run('D', routes)
      expect(refused.status).toBe(1)
      expect(refused.out).toContain(
        'NULL (unset; see ALLOW_NULL_BACKUP) mailer_subjects_recovery',
      )
      expect(refused.calls.map((c) => c.method)).toEqual(['GET'])
      expect(backups(refused.home)).toEqual([])

      const allowed = run('D', routes, {
        CONFIRM: PROD,
        ALLOW_NULL_BACKUP: '1',
      })
      expect(allowed.status).toBe(0)
      const saved = /Previous values saved to (\S+)/.exec(allowed.out)![1]
      expect(JSON.parse(readFileSync(saved, 'utf8'))).toEqual(unset)
    })

    it('a rollback refuses a backup holding null, unless ALLOW_NULL_BACKUP=1', () => {
      const { home } = sandbox({})
      const backup = writeBackup(home, {
        ...previous,
        mailer_subjects_recovery: null,
      })
      const routes = {
        [`PATCH ${API}`]: { status: 200 },
        [`GET ${API}`]: {
          status: 200,
          body: {
            ...applied,
            ...pick(previous, TEMPLATE_KEYS),
            mailer_subjects_recovery: null,
          },
        },
      }
      const refused = run(
        'D-rollback-templates',
        routes,
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(refused.status).toBe(1)
      expect(refused.calls).toEqual([])
      const allowed = run(
        'D-rollback-templates',
        routes,
        { CONFIRM: PROD, BACKUP: backup, ALLOW_NULL_BACKUP: '1' },
        home,
      )
      expect(allowed.status).toBe(0)
    })

    it('a malformed backup is refused without printing its content', () => {
      const { home } = sandbox({})
      const backup = join(home, 'auth-backup-D-x.json')
      writeFileSync(
        backup,
        '{"mailer_subjects_recovery": "SECRET-MARKER", oops',
      )
      chmodSync(backup, 0o600)
      const { status, out, calls } = run(
        'D-rollback-templates',
        {},
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(status).toBe(1)
      expect(out).toContain('content hidden')
      expect(out).not.toContain('SECRET-MARKER')
      expect(calls).toEqual([])
    })

    // Every internal variable, set in the caller's environment as an
    // attacker or a stale shell would: none may stand in for the script's.
    const contaminated = (home: string) => {
      const empty = join(home, 'empty.json')
      writeFileSync(empty, '{}')
      const garbage = join(home, 'garbage.json')
      writeFileSync(garbage, 'LEAK-MARKER not json')
      return {
        expect_file: empty,
        payload_file: garbage,
        backup_file: join(home, 'stray-backup.json'),
        backup: join(home, 'stray-backup.json'),
        require: '{}',
        build: '({})',
        expect: '{}',
        keys: 'site_url',
        plan: 'nothing',
        secrets: '',
        pre: garbage,
        body: empty,
        saved: '{}',
        nulls: 'allow-null',
        verify_only: '1',
      }
    }

    it('D-verify ignores inherited internal variables: it still checks', () => {
      const { home } = sandbox({})
      const { status, out, calls } = run(
        'D-verify',
        { [`GET ${API}`]: { status: 200, body: { ...settled, ...previous } } },
        contaminated(home),
        home,
      )
      expect(status).toBe(1)
      expect(out).toContain('DIFF password_min_length')
      expect(calls.map((c) => c.method)).toEqual(['GET'])
      expect(out).not.toContain('LEAK-MARKER')
    })

    it('D ignores inherited internal variables: preconditions and nulls still hold', () => {
      const { home } = sandbox({})
      const drifted = run(
        'D',
        {
          [`GET ${API}`]: {
            status: 200,
            body: { ...settled, ...previous, mailer_autoconfirm: true },
          },
        },
        { CONFIRM: PROD, ...contaminated(home) },
        home,
      )
      expect(drifted.status).toBe(1)
      expect(drifted.out).toContain('production is not as batch D expects')
      expect(drifted.calls.map((c) => c.method)).toEqual(['GET'])

      const other = sandbox({}).home
      const unset = run(
        'D',
        {
          [`GET ${API}`]: {
            status: 200,
            body: { ...settled, ...previous, mailer_subjects_recovery: null },
          },
        },
        { CONFIRM: PROD, ...contaminated(other) },
        other,
      )
      expect(unset.status).toBe(1)
      expect(unset.out).toContain('NULL (unset; see ALLOW_NULL_BACKUP)')
      expect(unset.calls.map((c) => c.method)).toEqual(['GET'])
    })

    it('inherited exported names reach no child, even with an oversized backup', () => {
      const { home } = sandbox({})
      const tmp = join(home, 'tmp')
      mkdirSync(tmp)
      const envLog = join(home, 'env.log')
      // A previous template well over exec's 128 KiB per-entry limit.
      const big = 'x'.repeat(200 * 1024)
      const { status, out, calls } = run(
        'D',
        {
          [`GET ${API}`]: [
            {
              status: 200,
              body: {
                ...settled,
                ...previous,
                mailer_templates_recovery_content: big,
              },
            },
            { status: 200, body: { ...settled, ...applied } },
          ],
          [`PATCH ${API}`]: { status: 200 },
        },
        {
          CONFIRM: PROD,
          TMPDIR: tmp,
          STUB_ENV_LOG: envLog,
          ...contaminated(home),
        },
        home,
      )
      expect(out).toContain('Batch applied and verified.')
      expect(status).toBe(0)
      expect(calls.map((c) => c.method)).toEqual(['GET', 'PATCH', 'GET'])
      const children = readFileSync(envLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { names: string[]; bytes: number })
      expect(children).toHaveLength(3)
      for (const c of children) {
        expect(c.names).toEqual([])
        expect(c.bytes).toBeLessThan(64 * 1024)
      }
      // The EXIT trap ran: no private temp file is left.
      expect(readdirSync(tmp)).toEqual([])
    })

    it('D-inspect: one GET, null/set/missing per field, no values', () => {
      const current: Record<string, unknown> = {
        ...settled,
        ...applied,
        mailer_subjects_recovery: null,
      }
      delete current.rate_limit_email_sent
      const { status, out, calls } = run(
        'D-inspect',
        { [`GET ${API}`]: { status: 200, body: current } },
        {},
      )
      // Any unset field: exit 1, so a script or person can't miss it.
      expect(status).toBe(1)
      expect(calls.map((c) => c.method)).toEqual(['GET'])
      expect(out).toMatch(/null\s+mailer_subjects_recovery/)
      expect(out).toMatch(/MISSING\s+rate_limit_email_sent/)
      expect(out).toMatch(/set\s+password_min_length/)
      expect(out).toContain('2 field(s) not set')
      // Field names and states only: no template, subject or secret.
      expect(out).not.toContain('Confirm your email address')
      expect(out).not.toContain('token_hash')
      expect(out).not.toContain(settled.security_captcha_secret)

      const all = run(
        'D-inspect',
        { [`GET ${API}`]: { status: 200, body: { ...settled, ...applied } } },
        {},
      )
      expect(all.status).toBe(0)
      expect(all.out).toContain('Every batch D field holds a value')
    })

    it('after a failed final GET, points to the read-only D-verify', () => {
      const { status, out } = run('D', {
        [`GET ${API}`]: [
          { status: 200, body: { ...settled, ...previous } },
          { status: 503 },
        ],
        [`PATCH ${API}`]: { status: 200 },
      })
      expect(status).toBe(1)
      expect(out).toContain('scripts/configure-prod-auth.sh D-verify')
      expect(out).not.toContain('re-run')
    })

    it('D-verify only reads: one GET, no confirmation, no backup', () => {
      const ok = run(
        'D-verify',
        { [`GET ${API}`]: { status: 200, body: { ...settled, ...applied } } },
        {},
      )
      expect(ok.status).toBe(0)
      expect(ok.calls.map((c) => c.method)).toEqual(['GET'])
      expect(ok.out).toContain('Production matches the batch.')
      expect(backups(ok.home)).toEqual([])

      const before = run(
        'D-verify',
        { [`GET ${API}`]: { status: 200, body: { ...settled, ...previous } } },
        {},
      )
      expect(before.status).toBe(1)
      expect(before.out).toContain('DIFF password_min_length')
      expect(before.calls.map((c) => c.method)).toEqual(['GET'])
    })

    it('D-rollback-templates restores only the six email fields', () => {
      const { home } = sandbox({})
      const backup = writeBackup(home, previous)
      const { status, out, calls } = run(
        'D-rollback-templates',
        {
          [`PATCH ${API}`]: { status: 200 },
          [`GET ${API}`]: {
            status: 200,
            body: { ...applied, ...pick(previous, TEMPLATE_KEYS) },
          },
        },
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(status).toBe(0)
      // No precondition GET: PATCH first, then the verifying GET.
      expect(calls.map((c) => c.method)).toEqual(['PATCH', 'GET'])
      expect(JSON.parse(calls[0].stdin)).toEqual(pick(previous, TEMPLATE_KEYS))
      expect(out).toContain('Batch applied and verified.')
    })

    it('D-rollback lowers the password policy only with ALLOW_SECURITY_DOWNGRADE=1', () => {
      const { home } = sandbox({})
      const backup = writeBackup(home, previous)
      const routes = {
        [`PATCH ${API}`]: { status: 200 },
        [`GET ${API}`]: { status: 200, body: { ...settled, ...previous } },
      }
      const refused = run(
        'D-rollback',
        routes,
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(refused.status).toBe(1)
      expect(refused.out).toContain('ALLOW_SECURITY_DOWNGRADE=1')
      expect(refused.calls).toEqual([])

      const { status, out, calls } = run(
        'D-rollback',
        routes,
        { CONFIRM: PROD, BACKUP: backup, ALLOW_SECURITY_DOWNGRADE: '1' },
        home,
      )
      expect(status).toBe(0)
      expect(calls.map((c) => c.method)).toEqual(['PATCH', 'GET'])
      expect(JSON.parse(calls[0].stdin)).toEqual(previous)
      expect(out).toContain('Batch applied and verified.')
    })

    it.each([
      ['another field', { ...previous, site_url: 'https://evil.example' }],
      ['a missing field', { rate_limit_email_sent: 2 }],
      ['a wrong type', { ...previous, password_min_length: '6' }],
    ])('rollback refuses a backup with %s', (_, content) => {
      const { home } = sandbox({})
      const backup = writeBackup(home, content)
      const { status, out, calls } = run(
        'D-rollback-templates',
        {},
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(status).toBe(1)
      expect(out).toContain('is not a batch D backup')
      expect(calls).toEqual([])
    })

    it('names no unexpected field of a backup, only counts them', () => {
      const { home } = sandbox({})
      const backup = writeBackup(home, {
        ...previous,
        'evil\u001b[31mkey': 1,
        another: 2,
      })
      const { status, out } = run(
        'D-rollback-templates',
        {},
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(status).toBe(1)
      expect(out).toContain('2 unexpected field(s)')
      expect(out).not.toContain('evil')
      expect(out).not.toContain('another')
    })

    it('a rollback sends its payload from a private file, not the environment', () => {
      const { home } = sandbox({})
      const backup = writeBackup(home, previous)
      const { status, calls } = run(
        'D-rollback-templates',
        {
          [`PATCH ${API}`]: { status: 200 },
          [`GET ${API}`]: {
            status: 200,
            body: { ...applied, ...pick(previous, TEMPLATE_KEYS) },
          },
        },
        { CONFIRM: PROD, BACKUP: backup },
        home,
      )
      expect(status).toBe(0)
      const body = calls[0].args[calls[0].args.indexOf('--data-binary') + 1]
      expect(body).toMatch(/^@\//)
      expect(JSON.parse(calls[0].stdin)).toEqual(pick(previous, TEMPLATE_KEYS))
      // Removed on exit.
      expect(existsSync(body.slice(1))).toBe(false)
    })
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

  // #45: release.yml runs this after "Smoke production". Read-only: the
  // public settings endpoint, never the probes that could create a user.
  describe('--settings-only', () => {
    const settingsOnly = (
      routes: Record<string, Route>,
      overrides: Record<string, string> = {},
    ) =>
      runScript(
        'scripts/check-prod-auth.sh',
        ['--settings-only'],
        sandbox().home,
        { ...env, ...overrides },
        routes,
      )

    it('checks the settings and sends nothing else', () => {
      const { status, out, calls } = settingsOnly({
        [`GET ${PROD_URL}/auth/v1/settings`]: { status: 200, body: settings },
      })
      expect(status).toBe(0)
      expect(out).toContain('prod auth: OK (settings only')
      expect(calls.map((c) => c.method)).toEqual(['GET'])
      // -q first: no ~/.curlrc can add a request or change the method.
      expect(calls[0].args[0]).toBe('-q')
    })

    it('names each setting that is off', () => {
      const { status, out, calls } = settingsOnly({
        [`GET ${PROD_URL}/auth/v1/settings`]: {
          status: 200,
          body: { ...settings, mailer_autoconfirm: true },
        },
      })
      expect(status).toBe(1)
      expect(out).toContain(
        'prod auth: FAIL: email confirmation is not required',
      )
      expect(calls.map((c) => c.method)).toEqual(['GET'])
    })

    it('fails clearly, before any call, when the key is missing', () => {
      const { status, out, calls } = settingsOnly(
        {},
        { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '' },
      )
      expect(status).toBe(1)
      expect(out).toContain(
        'prod auth: FAIL: NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set',
      )
      expect(calls).toEqual([])
    })
  })

  // Exactly no argument, or exactly one --settings-only: anything else
  // could fall through to the probes that create users.
  it.each([
    [['--settings']],
    [['']],
    [['', '--settings-only']],
    [['--settings-only', '']],
    [['--settings-only', '--settings-only']],
    [['--settings-only', 'extra']],
  ])('refuses the arguments %j before any call', (args) => {
    const { status, out, calls } = runScript(
      'scripts/check-prod-auth.sh',
      args,
      sandbox().home,
      env,
      {},
    )
    expect(status).toBe(1)
    expect(out).toContain('usage: scripts/check-prod-auth.sh [--settings-only]')
    expect(calls).toEqual([])
  })

  it('reads no curl config on any call, probes included', () => {
    const { status, calls } = check({
      [`GET ${PROD_URL}/auth/v1/settings`]: { status: 200, body: settings },
      [`POST ${PROD_URL}/auth/v1/signup`]: {
        status: 400,
        body: { error_code: 'captcha_failed' },
      },
    })
    expect(status).toBe(0)
    expect(calls.length).toBe(3)
    for (const call of calls) expect(call.args[0]).toBe('-q')
  })
})
