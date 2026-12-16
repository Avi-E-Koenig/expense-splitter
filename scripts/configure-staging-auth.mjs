#!/usr/bin/env node
// Staging Auth settings for the hosted acceptance in the release (#75), for
// the maintainer to run. Staging only (supabase/targets.json); public
// sign-up stays off and is never written. Changes three fields:
//   site_url             http://localhost:3100 (the CI candidate)
//   uri_allow_list       http://localhost:3100/auth/callback only
//   password_min_length  8 (production's, #17)
// Usage: node scripts/configure-staging-auth.mjs <verify|apply|rollback>
//   verify    read-only: one GET, prints the three fields and sign-up
//   apply     without CONFIRM: a preflight that writes nothing. With
//             CONFIRM=<staging ref>: saves the current three fields to a
//             new chmod-600 file in ~/.config/expense-splitter/, PATCHes
//             only them, then GET-verifies.
//   rollback  CONFIRM=<staging ref> BACKUP=<file>: restores a backup apply
//             wrote, then GET-verifies.
// Needs the Supabase CLI login (~/.supabase/access-token), never printed.
// Responses can hold secrets (SMTP, CAPTCHA): only the fields above are
// ever read from them or printed.
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** A failure whose message is safe to print. */
export class ConfigError extends Error {}

export const WANT = Object.freeze({
  site_url: 'http://localhost:3100',
  uri_allow_list: 'http://localhost:3100/auth/callback',
  password_min_length: 8,
})
const FIELDS = Object.keys(WANT)

const fail = (msg) => {
  throw new ConfigError(msg)
}

/** Only the three fields, type-checked: what a backup may hold. */
function pick(config, what) {
  const out = {}
  for (const k of FIELDS) {
    const v = config?.[k]
    if (typeof v !== typeof WANT[k]) fail(`${what}: ${k} missing or mistyped`)
    out[k] = v
  }
  return out
}

/**
 * @param {string[]} args
 * @param {{
 *   targets: Record<string, string>,
 *   token: string,
 *   fetch: (url: string, init?: RequestInit) => Promise<Response>,
 *   log: (line: string) => void,
 *   confirm?: string,
 *   backupPath?: string,
 *   readBackup?: (path: string) => string,
 *   writeBackup?: (path: string, data: string) => void,
 *   backupDir?: string,
 *   now?: Date,
 * }} deps
 */
export async function run([command], deps) {
  const { targets, token, fetch, log, confirm } = deps
  const ref = targets.staging
  if (!/^[a-z0-9]{20}$/.test(ref ?? '') || ref === targets.production)
    fail('supabase/targets.json: no distinct staging ref; refusing')
  if (!['verify', 'apply', 'rollback'].includes(command))
    fail('usage: configure-staging-auth.mjs <verify|apply|rollback>')

  const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`
  const call = async (method, body) => {
    let res
    try {
      res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      })
    } catch {
      fail(`${method} config: request failed`)
    }
    if (!res.ok) fail(`${method} config: HTTP ${res.status}`)
    if (method !== 'GET') return null // the PATCH echo may hold secrets
    try {
      return await res.json()
    } catch {
      fail('GET config: malformed response')
    }
  }
  /** Prints the fields against `want`; returns how many differ. */
  const report = (config, want) => {
    let diff = 0
    for (const k of FIELDS) {
      const ok = config[k] === want[k]
      if (!ok) diff++
      log(
        `${ok ? 'OK' : 'DIFF'} ${k}: ${JSON.stringify(config[k])}${ok ? '' : ` (want ${JSON.stringify(want[k])})`}`,
      )
    }
    const off = config.disable_signup === true
    if (!off) diff++
    log(
      `${off ? 'OK' : 'DIFF'} disable_signup: ${JSON.stringify(config.disable_signup)}`,
    )
    return diff
  }
  const verify = async (want) => {
    const diff = report(await call('GET'), want)
    if (diff) fail(`${diff} setting(s) differ`)
  }

  if (command === 'verify') return verify(WANT)

  let target = WANT
  if (command === 'rollback') {
    let parsed
    try {
      parsed = JSON.parse(deps.readBackup(deps.backupPath ?? ''))
    } catch {
      fail('BACKUP=<file> is missing or unreadable')
    }
    if (
      !parsed ||
      Object.keys(parsed).sort().join() !== [...FIELDS].sort().join()
    )
      fail('BACKUP is not a backup from apply')
    target = pick(parsed, 'BACKUP')
  }

  const before = await call('GET')
  if (before?.disable_signup !== true)
    fail(
      'staging public sign-up is on; this script never turns it off, refusing',
    )
  const current = pick(before, 'GET config')
  if (confirm !== ref) {
    for (const k of FIELDS)
      log(
        `would set ${k}: ${JSON.stringify(current[k])} -> ${JSON.stringify(target[k])}`,
      )
    fail(`preflight only, nothing written: pass CONFIRM=${ref} to ${command}`)
  }
  if (command === 'apply') {
    const stamp = (deps.now ?? new Date())
      .toISOString()
      .replace(/[:.]/g, '-')
      .replace('-000Z', 'Z')
    const path = `${deps.backupDir}/staging-auth-backup-${stamp}.json`
    deps.writeBackup(path, JSON.stringify(current, null, 2))
    log(`backup: ${path}`)
  }
  await call('PATCH', target)
  await verify(target)
  log(`${command}: staging Auth settings written and verified`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const repo = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url))
  try {
    let token
    try {
      token = readFileSync(`${homedir()}/.supabase/access-token`, 'utf8').trim()
    } catch {
      throw new ConfigError('no Supabase CLI login (~/.supabase/access-token)')
    }
    await run(process.argv.slice(2), {
      targets: JSON.parse(readFileSync(repo('supabase/targets.json'), 'utf8')),
      token,
      fetch: globalThis.fetch,
      log: console.log,
      confirm: process.env.CONFIRM,
      backupPath: process.env.BACKUP,
      readBackup: (p) => readFileSync(p, 'utf8'),
      // wx: never overwrite an earlier backup; 600: owner only.
      writeBackup: (p, data) =>
        writeFileSync(p, data, { flag: 'wx', mode: 0o600 }),
      backupDir: `${homedir()}/.config/expense-splitter`,
    })
  } catch (e) {
    console.error(
      `configure-staging-auth: ${e instanceof ConfigError ? e.message : 'unexpected error (details hidden)'}`,
    )
    process.exit(1)
  }
}
