#!/usr/bin/env node
// Verify every provider credential in the private env file with one harmless
// live call each (#4). Prints PASS/FAIL and entry NAMES only, never values:
// provider responses are reduced to a status or an error code before output.
//
// Usage: node scripts/check-keys.mjs [env-file]
//   default env file: ~/.config/expense-splitter/.env (must be chmod 600)
// Exit code: 0 when every check passes, 1 otherwise.
import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { connect } from 'node:tls'
import { promisify } from 'node:util'

const envFile = process.argv[2] ?? `${homedir()}/.config/expense-splitter/.env`
const targets = JSON.parse(
  readFileSync(new URL('../supabase/targets.json', import.meta.url)),
)

if ((statSync(envFile).mode & 0o777) !== 0o600) {
  console.error(`check-keys: ${envFile} must be chmod 600`)
  process.exit(1)
}
// KEY=VALUE lines; values are kept in memory only.
const env = {}
for (const line of readFileSync(envFile, 'utf8').split('\n')) {
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
  if (m) env[m[1]] = m[2]
}
const need = (...names) => {
  const missing = names.filter((n) => !env[n])
  if (missing.length) throw new Error(`missing ${missing.join(', ')}`)
}
const timeout = () => AbortSignal.timeout(20_000)

const checks = {
  // A dummy token must be rejected as invalid-input-response; an invalid
  // secret is reported as invalid-input-secret instead.
  async 'Turnstile secret (TURNSTILE_SECRET_KEY)'() {
    need('TURNSTILE_SECRET_KEY')
    const res = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        body: new URLSearchParams({
          secret: env.TURNSTILE_SECRET_KEY,
          response: 'dummy-token',
        }),
        signal: timeout(),
      },
    )
    const codes = (await res.json())['error-codes'] ?? []
    if (codes.includes('invalid-input-secret'))
      throw new Error('secret rejected')
    if (!codes.includes('invalid-input-response'))
      throw new Error(`unexpected: ${codes.join(',')}`)
  },
  // A bogus code with a valid client gives invalid_grant; a bad client id or
  // secret gives invalid_client.
  async 'Google OAuth client (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET)'() {
    need('GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET')
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: env.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
        code: 'bogus-code',
        grant_type: 'authorization_code',
        redirect_uri: `https://${targets.production}.supabase.co/auth/v1/callback`,
      }),
      signal: timeout(),
    })
    const { error } = await res.json()
    if (error !== 'invalid_grant')
      throw new Error(`expected invalid_grant, got ${error}`)
  },
  // AUTH PLAIN over implicit TLS, then QUIT: logs in, sends nothing.
  async 'SMTP login (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD)'() {
    need('SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD')
    if (env.SMTP_PORT !== '465')
      throw new Error('SMTP_PORT must be 465 (implicit TLS)')
    const auth = Buffer.from(
      `\0${env.SMTP_USER}\0${env.SMTP_PASSWORD}`,
    ).toString('base64')
    await new Promise((resolve, reject) => {
      const sock = connect({
        host: env.SMTP_HOST,
        port: 465,
        servername: env.SMTP_HOST,
      })
      sock.setTimeout(20_000, () => sock.destroy(new Error('timeout')))
      const steps = [
        ['220', 'EHLO check-keys.local'],
        ['250', `AUTH PLAIN ${auth}`],
        ['235', 'QUIT'],
      ]
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk
        // A reply ends with a line "NNN <text>" (no dash after the code).
        const lines = buf.split('\r\n')
        const last = lines.at(-2)
        if (!last || last[3] === '-') return
        buf = ''
        const step = steps.shift()
        if (!step) return sock.end(resolve)
        if (!last.startsWith(step[0])) {
          sock.destroy()
          return reject(
            new Error(`SMTP replied ${last.slice(0, 3)}, expected ${step[0]}`),
          )
        }
        sock.write(`${step[1]}\r\n`)
        if (step[1] === 'QUIT') sock.end(resolve)
      })
      sock.on('error', reject)
    })
  },
  async 'Supabase publishable key (NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)'() {
    need('NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
    if (
      env.NEXT_PUBLIC_SUPABASE_URL !==
      `https://${targets.production}.supabase.co`
    )
      throw new Error('NEXT_PUBLIC_SUPABASE_URL is not the production API URL')
    const res = await fetch(
      `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/settings`,
      {
        headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
        signal: timeout(),
      },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  },
  // The admin user list (one row) needs the secret key; the result is dropped.
  async 'Supabase secret key (SUPABASE_SECRET_KEY)'() {
    need('NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SECRET_KEY')
    const res = await fetch(
      `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users?per_page=1`,
      {
        headers: {
          apikey: env.SUPABASE_SECRET_KEY,
          authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`,
        },
        signal: timeout(),
      },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  },
  async 'Staging publishable key (STAGING_NEXT_PUBLIC_SUPABASE_URL, STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)'() {
    need(
      'STAGING_NEXT_PUBLIC_SUPABASE_URL',
      'STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    )
    if (
      env.STAGING_NEXT_PUBLIC_SUPABASE_URL !==
      `https://${targets.staging}.supabase.co`
    )
      throw new Error(
        'STAGING_NEXT_PUBLIC_SUPABASE_URL is not the staging API URL',
      )
    const res = await fetch(
      `${env.STAGING_NEXT_PUBLIC_SUPABASE_URL}/auth/v1/settings`,
      {
        headers: { apikey: env.STAGING_NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
        signal: timeout(),
      },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  },
  async 'Exchange rates (CURRENCY_API_BASE_URL, CURRENCY_API_KEY)'() {
    need('CURRENCY_API_BASE_URL', 'CURRENCY_API_KEY')
    const base = new URL(env.CURRENCY_API_BASE_URL)
    if (base.protocol !== 'https:')
      throw new Error('CURRENCY_API_BASE_URL must be https')
    const res = await fetch(
      `${base.href.replace(/\/$/, '')}/${env.CURRENCY_API_KEY}/latest/USD`,
      {
        signal: timeout(),
      },
    )
    const { result, 'error-type': err } = await res.json()
    if (result !== 'success') throw new Error(`result ${result} (${err})`)
  },
  // Production and staging DB passwords via the pooler, read-only: the CLI
  // lists migrations. The password goes in PGPASSWORD, never in the URL.
  async 'Production DB (SUPABASE_DB_PASSWORD, SUPABASE_DB_POOLER_HOST)'() {
    await dbCheck('production', 'SUPABASE_DB_PASSWORD')
  },
  async 'Staging DB (STAGING_SUPABASE_DB_PASSWORD, SUPABASE_DB_POOLER_HOST)'() {
    await dbCheck('staging', 'STAGING_SUPABASE_DB_PASSWORD')
  },
  async 'Vercel token (VERCEL_TOKEN)'() {
    need('VERCEL_TOKEN')
    // Read the project the release deploys to (constants as in
    // setup-deploy-secrets.sh): proves the token can see it.
    const res = await fetch(
      'https://api.vercel.com/v9/projects/prj_AhwHFElwQx3AH2KKF99OHKw8dj39?teamId=team_jLU51oQrkWIYupaKYnQ9Td58',
      {
        headers: { authorization: `Bearer ${env.VERCEL_TOKEN}` },
        signal: timeout(),
      },
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  },
}

async function dbCheck(target, passwordName) {
  need(passwordName, 'SUPABASE_DB_POOLER_HOST')
  if (
    !/^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(
      env.SUPABASE_DB_POOLER_HOST,
    )
  )
    throw new Error('SUPABASE_DB_POOLER_HOST is not a Supabase pooler host')
  const url = `postgresql://postgres.${targets[target]}@${env.SUPABASE_DB_POOLER_HOST}:5432/postgres?sslmode=require`
  try {
    await promisify(execFile)(
      'npx',
      ['supabase', 'migration', 'list', '--db-url', url],
      {
        env: { ...process.env, PGPASSWORD: env[passwordName] },
        timeout: 60_000,
      },
    )
  } catch {
    // The CLI's output could quote connection details: keep it hidden.
    throw new Error('connection or login failed')
  }
}

let failed = 0
for (const [name, check] of Object.entries(checks)) {
  try {
    await check()
    console.log(`PASS  ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}: ${e.message}`)
  }
}
console.log(failed ? `${failed} check(s) failed` : 'All credentials verified.')
process.exit(failed ? 1 : 0)
