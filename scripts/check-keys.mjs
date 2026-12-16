#!/usr/bin/env node
// Verify every provider credential in the private env file with one harmless
// live call each (#4). Prints PASS/FAIL/SKIP and entry NAMES only.
//
// Usage: node scripts/check-keys.mjs [env-file]
//   default env file: ~/.config/expense-splitter/.env (must be chmod 600)
// Exit code: 0 when every check passes, 1 otherwise.
//
// Secret safety:
// - Every destination is validated before a credential is sent to it
//   (exact Supabase ref hosts, SMTP host, exchange-rate origin, pooler host).
// - Credential-bearing requests refuse redirects (redirect: 'error').
// - Output is only controlled messages: HTTP statuses and allowlisted
//   provider error codes. Raw exception text and response bodies are never
//   printed (a body or an error message could echo a credential).
// - A check that others depend on (the production URL, the pooler host)
//   failing makes them SKIP instead of sending their credential.
import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { connect } from 'node:tls'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { EXCHANGE_RATE_API_BASE } from '../lib/fx/endpoint.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
export const SMTP_HOST = 'smtp.forwardemail.net'
// One origin for the app and this check (lib/fx/endpoint.mjs), not an env var.
export const CURRENCY_BASE = EXCHANGE_RATE_API_BASE
// The production app (lib/auth/redirect.ts PRODUCTION_ORIGIN; a .ts file, so
// not imported here). The CRON_SECRET check calls its refresher route.
export const APP_ORIGIN = 'https://split.avi-koenig.dev'
const POOLER_HOST = /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/

/** A failure whose message is safe to print. Anything else is hidden. */
export class CheckError extends Error {}

/** Read KEY=VALUE lines; values stay in memory. */
export function parseEnv(text) {
  const env = {}
  for (const line of text.split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
    if (m) env[m[1]] = m[2]
  }
  return env
}

// A provider code may be printed only when it is on the check's allowlist.
const codeOrOther = (code, allowed) => (allowed.includes(code) ? code : 'other')

/**
 * Run every check. deps: { env, targets, fetch, smtpLogin, dbLogin, log }.
 * Returns the number of failed or skipped checks.
 */
export async function runChecks({
  env,
  targets,
  fetch,
  smtpLogin,
  dbLogin,
  log,
}) {
  const need = (...names) => {
    const missing = names.filter((n) => !env[n])
    if (missing.length) throw new CheckError(`missing ${missing.join(', ')}`)
  }
  const prodUrl = `https://${targets.production}.supabase.co`
  const stagingUrl = `https://${targets.staging}.supabase.co`

  // No redirects and a timeout; a failure says nothing about the request.
  const call = async (url, init = {}) => {
    try {
      return await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      })
    } catch {
      throw new CheckError(
        'request failed (network error, timeout or redirect)',
      )
    }
  }
  const json = async (res) => {
    try {
      return await res.json()
    } catch {
      throw new CheckError(`malformed response (HTTP ${res.status})`)
    }
  }
  const ok = (res) => {
    if (!res.ok) throw new CheckError(`HTTP ${res.status}`)
  }

  const checks = [
    {
      // A dummy token must be rejected as invalid-input-response; a bad
      // secret is reported as invalid-input-secret instead.
      name: 'Turnstile secret (TURNSTILE_SECRET_KEY)',
      async run() {
        need('TURNSTILE_SECRET_KEY')
        const res = await call(
          'https://challenges.cloudflare.com/turnstile/v0/siteverify',
          {
            method: 'POST',
            body: new URLSearchParams({
              secret: env.TURNSTILE_SECRET_KEY,
              response: 'dummy-token',
            }),
          },
        )
        const body = await json(res)
        const codes = Array.isArray(body?.['error-codes'])
          ? body['error-codes']
          : []
        if (codes.includes('invalid-input-secret'))
          throw new CheckError('secret rejected')
        if (!codes.includes('invalid-input-response'))
          throw new CheckError(`unexpected answer (HTTP ${res.status})`)
      },
    },
    {
      // A bogus code with a valid client gives invalid_grant; a bad client
      // id or secret gives invalid_client.
      name: 'Google OAuth client (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET)',
      async run() {
        need('GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET')
        const res = await call('https://oauth2.googleapis.com/token', {
          method: 'POST',
          body: new URLSearchParams({
            client_id: env.GOOGLE_OAUTH_CLIENT_ID,
            client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
            code: 'bogus-code',
            grant_type: 'authorization_code',
            redirect_uri: `${prodUrl}/auth/v1/callback`,
          }),
        })
        const error = (await json(res))?.error
        if (error !== 'invalid_grant')
          throw new CheckError(
            `expected invalid_grant, got ${codeOrOther(error, ['invalid_client', 'unauthorized_client', 'invalid_request'])}`,
          )
      },
    },
    {
      name: 'SMTP login (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD)',
      async run() {
        need('SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD')
        if (env.SMTP_HOST !== SMTP_HOST)
          throw new CheckError(`SMTP_HOST is not ${SMTP_HOST}`)
        if (env.SMTP_PORT !== '465')
          throw new CheckError('SMTP_PORT must be 465 (implicit TLS)')
        await smtpLogin({
          host: SMTP_HOST,
          user: env.SMTP_USER,
          pass: env.SMTP_PASSWORD,
        })
      },
    },
    {
      id: 'prod',
      name: 'Supabase publishable key (NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)',
      async run() {
        need('NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
        if (env.NEXT_PUBLIC_SUPABASE_URL !== prodUrl)
          throw new CheckError(
            'NEXT_PUBLIC_SUPABASE_URL is not the production API URL',
          )
        ok(
          await call(`${prodUrl}/auth/v1/settings`, {
            headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
          }),
        )
      },
    },
    {
      // The admin user list (one row) needs the secret key; the rows are
      // dropped. Runs only once the production URL itself checked out.
      after: 'prod',
      name: 'Supabase secret key (SUPABASE_SECRET_KEY)',
      async run() {
        need('SUPABASE_SECRET_KEY')
        ok(
          await call(`${prodUrl}/auth/v1/admin/users?per_page=1`, {
            headers: {
              apikey: env.SUPABASE_SECRET_KEY,
              authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`,
            },
          }),
        )
      },
    },
    {
      name: 'Staging publishable key (STAGING_NEXT_PUBLIC_SUPABASE_URL, STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)',
      async run() {
        need(
          'STAGING_NEXT_PUBLIC_SUPABASE_URL',
          'STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
        )
        if (env.STAGING_NEXT_PUBLIC_SUPABASE_URL !== stagingUrl)
          throw new CheckError(
            'STAGING_NEXT_PUBLIC_SUPABASE_URL is not the staging API URL',
          )
        ok(
          await call(`${stagingUrl}/auth/v1/settings`, {
            headers: {
              apikey: env.STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
            },
          }),
        )
      },
    },
    {
      name: 'Exchange rates (CURRENCY_API_KEY)',
      async run() {
        need('CURRENCY_API_KEY')
        if (!/^[A-Za-z0-9]+$/.test(env.CURRENCY_API_KEY))
          throw new CheckError('CURRENCY_API_KEY is not alphanumeric')
        // Bearer auth, as the refresher sends it (docs/fx.md §1): the key
        // is never in a URL.
        const body = await json(
          await call(`${CURRENCY_BASE}/latest/USD`, {
            headers: { authorization: `Bearer ${env.CURRENCY_API_KEY}` },
          }),
        )
        if (body?.result !== 'success')
          throw new CheckError(
            `result ${codeOrOther(body?.['error-type'], ['invalid-key', 'inactive-account', 'quota-reached'])}`,
          )
      },
    },
    {
      // The deployed refresher in check mode (docs/fx.md §0): it verifies
      // the secret and that its other two variables are present, and
      // claims nothing, calls no provider and spends no budget. It does
      // not prove the other two are valid (the entries above do).
      name: 'Cron secret (CRON_SECRET)',
      async run() {
        need('CRON_SECRET')
        if (!/^[0-9a-f]{64}$/.test(env.CRON_SECRET))
          throw new CheckError('CRON_SECRET is not 64 hex characters')
        const res = await call(`${APP_ORIGIN}/api/fx/refresh?check=1`, {
          headers: { authorization: `Bearer ${env.CRON_SECRET}` },
        })
        if (res.status === 204) return
        if (res.status === 401)
          throw new CheckError('rejected by the deployed app (not its value)')
        if (res.status === 503) {
          const missing = (await json(res))?.missing
          const names = (Array.isArray(missing) ? missing : []).filter((n) =>
            ['CURRENCY_API_KEY', 'SUPABASE_SECRET_KEY'].includes(n),
          )
          throw new CheckError(
            names.length
              ? `the deployed app is missing ${names.join(', ')}`
              : 'the deployed app has no CRON_SECRET (HTTP 503)',
          )
        }
        throw new CheckError(`HTTP ${res.status}`)
      },
    },
    {
      id: 'pooler',
      name: 'Pooler host (SUPABASE_DB_POOLER_HOST)',
      async run() {
        need('SUPABASE_DB_POOLER_HOST')
        if (!POOLER_HOST.test(env.SUPABASE_DB_POOLER_HOST))
          throw new CheckError(
            'SUPABASE_DB_POOLER_HOST is not a Supabase pooler host',
          )
      },
    },
    {
      after: 'pooler',
      name: 'Production DB (SUPABASE_DB_PASSWORD)',
      async run() {
        need('SUPABASE_DB_PASSWORD')
        await dbLogin({
          ref: targets.production,
          host: env.SUPABASE_DB_POOLER_HOST,
          password: env.SUPABASE_DB_PASSWORD,
        })
      },
    },
    {
      after: 'pooler',
      name: 'Staging DB (STAGING_SUPABASE_DB_PASSWORD)',
      async run() {
        need('STAGING_SUPABASE_DB_PASSWORD')
        await dbLogin({
          ref: targets.staging,
          host: env.SUPABASE_DB_POOLER_HOST,
          password: env.STAGING_SUPABASE_DB_PASSWORD,
        })
      },
    },
    {
      // Reads the project the release deploys to (constants as in
      // setup-deploy-secrets.sh): proves the token can see it.
      name: 'Vercel token (VERCEL_TOKEN)',
      async run() {
        need('VERCEL_TOKEN')
        ok(
          await call(
            'https://api.vercel.com/v9/projects/prj_AhwHFElwQx3AH2KKF99OHKw8dj39?teamId=team_jLU51oQrkWIYupaKYnQ9Td58',
            { headers: { authorization: `Bearer ${env.VERCEL_TOKEN}` } },
          ),
        )
      },
    },
  ]

  const passed = new Set()
  let failed = 0
  for (const check of checks) {
    if (check.after && !passed.has(check.after)) {
      failed++
      log(`SKIP  ${check.name}: depends on a failed check`)
      continue
    }
    try {
      await check.run()
      if (check.id) passed.add(check.id)
      log(`PASS  ${check.name}`)
    } catch (e) {
      failed++
      log(
        `FAIL  ${check.name}: ${e instanceof CheckError ? e.message : 'unexpected error (details hidden)'}`,
      )
    }
  }
  log(
    failed
      ? `${failed} check(s) failed or skipped`
      : 'All credentials verified.',
  )
  return failed
}

/** AUTH PLAIN over implicit TLS, then QUIT: logs in, sends nothing. */
export function smtpLogin({ host, user, pass }) {
  const auth = Buffer.from(`\0${user}\0${pass}`).toString('base64')
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port: 465, servername: host })
    sock.setTimeout(20_000, () => sock.destroy(new CheckError('SMTP timeout')))
    const steps = [
      ['220', 'EHLO check-keys.local'],
      ['250', `AUTH PLAIN ${auth}`],
      ['235', 'QUIT'],
    ]
    let buf = ''
    sock.on('data', (chunk) => {
      buf += chunk
      // A reply ends with a line "NNN <text>" (no dash after the code).
      const last = buf.split('\r\n').at(-2)
      if (!last || last[3] === '-') return
      buf = ''
      const step = steps.shift()
      if (!step) return sock.end(resolve)
      const code = last.slice(0, 3)
      if (code !== step[0]) {
        sock.destroy()
        // Only the numeric reply code: the reply text could quote the request.
        return reject(
          new CheckError(
            `SMTP replied ${/^\d{3}$/.test(code) ? code : 'garbage'}, expected ${step[0]}`,
          ),
        )
      }
      sock.write(`${step[1]}\r\n`)
      if (step[1] === 'QUIT') sock.end(resolve)
    })
    sock.on('error', (e) =>
      reject(
        e instanceof CheckError ? e : new CheckError('SMTP connection failed'),
      ),
    )
  })
}

/**
 * Log in through the pooler with the pinned CLI from node_modules (never an
 * npx download while PGPASSWORD is set), TLS verified against Supabase's
 * root CA as in db-push.sh. Read-only (lists migrations); output discarded.
 */
export async function dbLogin({ ref, host, password }) {
  const tls = `sslmode=verify-full&sslrootcert=${repoRoot}supabase/prod-ca-2021.crt`
  const url = `postgresql://postgres.${ref}@${host}:5432/postgres?${tls}`
  try {
    await promisify(execFile)(
      `${repoRoot}node_modules/.bin/supabase`,
      ['migration', 'list', '--db-url', url],
      {
        cwd: repoRoot,
        env: { ...process.env, PGPASSWORD: password },
        timeout: 60_000,
      },
    )
  } catch {
    throw new CheckError('connection or login failed')
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const envFile =
    process.argv[2] ?? `${homedir()}/.config/expense-splitter/.env`
  if ((statSync(envFile).mode & 0o777) !== 0o600) {
    console.error(`check-keys: ${envFile} must be chmod 600`)
    process.exit(1)
  }
  const failed = await runChecks({
    env: parseEnv(readFileSync(envFile, 'utf8')),
    targets: JSON.parse(
      readFileSync(`${repoRoot}supabase/targets.json`, 'utf8'),
    ),
    fetch: globalThis.fetch,
    smtpLogin,
    dbLogin,
    log: console.log,
  })
  process.exit(failed ? 1 : 0)
}
