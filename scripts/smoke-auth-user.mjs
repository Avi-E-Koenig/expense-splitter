#!/usr/bin/env node
// Production auth smoke helpers (#4). Values from the private env file are
// never printed; output is controlled messages, HTTP statuses, user ids and
// the test address given on the command line.
//
// Usage: node scripts/smoke-auth-user.mjs <command> <arg> [env-file]
//   signup <email>   public sign-up with the publishable key and a random
//                    throwaway password: Auth sends the verification email
//                    (the link is never followed). Fails while CAPTCHA is
//                    on, as it should. The new user is then marked
//                    app_metadata.smoke = true through the admin API.
//   find <email>     whether a user with that address exists (id only)
//   google -         users with a Google identity (id, created_at only)
//   delete <uuid>    delete one smoke user, then GET-verify it is gone (404).
//                    Needs CONFIRM=<production ref>, and the user must be a
//                    designated smoke account: app_metadata.smoke = true
//                    (admin-set by `signup`; users cannot edit app_metadata),
//                    or listed at run time in SMOKE_EMAILS or SMOKE_IDS
//                    (comma-separated; e.g. the maintainer's Google account
//                    after an OAuth test). user_metadata is user-editable,
//                    so it never authorizes a delete.
// Default env file: ~/.config/expense-splitter/.env (chmod 600).
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from './check-keys.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const EMAIL = /^[^@\s]+@[^@\s]+$/

/** A failure whose message is safe to print. Anything else is hidden. */
export class SmokeError extends Error {}

/**
 * Throws SmokeError on a controlled failure.
 * @param {string[]} args [command, arg]
 * @param {{
 *   env: Record<string, string>,
 *   ref: string,
 *   fetch: (url: string, init?: RequestInit) => Promise<Response>,
 *   log: (line: string) => void,
 *   confirm?: string,
 *   smokeEmails?: string[],
 *   smokeIds?: string[],
 * }} deps
 */
export async function run(
  [command, arg],
  { env, ref, fetch, log, confirm, smokeEmails = [], smokeIds = [] },
) {
  const fail = (msg) => {
    throw new SmokeError(msg)
  }
  const valid = { signup: EMAIL, find: EMAIL, google: /^-$/, delete: UUID }
  if (!valid[command]?.test(arg ?? ''))
    fail(
      'usage: smoke-auth-user.mjs <signup|find <email> | google - | delete <uuid>> [env-file]',
    )

  const url = `https://${ref}.supabase.co`
  if (env.NEXT_PUBLIC_SUPABASE_URL !== url)
    fail('NEXT_PUBLIC_SUPABASE_URL is not the production API URL')
  const call = async (path, init = {}) => {
    try {
      return await fetch(`${url}${path}`, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      })
    } catch {
      fail('request failed (network error, timeout or redirect)')
    }
  }
  const json = async (res) => {
    try {
      return await res.json()
    } catch {
      fail(`malformed response (HTTP ${res.status})`)
    }
  }
  const admin = () => {
    if (!env.SUPABASE_SECRET_KEY) fail('missing SUPABASE_SECRET_KEY')
    return {
      apikey: env.SUPABASE_SECRET_KEY,
      authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`,
    }
  }
  const allUsers = async () => {
    const all = []
    for (let page = 1; ; page++) {
      const res = await call(`/auth/v1/admin/users?per_page=100&page=${page}`, {
        headers: admin(),
      })
      if (!res.ok) fail(`user list: HTTP ${res.status}`)
      const users = (await json(res))?.users
      if (!Array.isArray(users)) fail('user list: malformed response')
      all.push(...users)
      if (users.length < 100) return all
    }
  }

  if (command === 'signup') {
    if (!env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
      fail('missing NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
    const res = await call('/auth/v1/signup', {
      method: 'POST',
      headers: {
        apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        email: arg,
        password: randomBytes(24).toString('base64url'),
      }),
    })
    const body = await json(res)
    if (!res.ok) {
      const code = body?.error_code ?? body?.code
      fail(
        `sign-up: HTTP ${res.status} ${typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : ''}`.trim(),
      )
    }
    const id = body?.id ?? body?.user?.id
    if (!UUID.test(id)) fail('sign-up: no user id in the response')
    log(`sign-up OK: user ${id}, confirmation sent to ${arg}`)
    // The admin-only marker that lets `delete` remove this user later.
    const mark = await call(`/auth/v1/admin/users/${id}`, {
      method: 'PUT',
      headers: { ...admin(), 'content-type': 'application/json' },
      body: JSON.stringify({ app_metadata: { smoke: true } }),
    })
    if (!mark.ok)
      fail(
        `smoke marker: HTTP ${mark.status}; delete ${id} with SMOKE_IDS=${id}`,
      )
    log(`marked ${id} as a smoke account (app_metadata.smoke)`)
  } else if (command === 'find') {
    const user = (await allUsers()).find(
      (u) => u.email?.toLowerCase() === arg.toLowerCase(),
    )
    log(user ? `exists: ${user.id}` : 'no such user')
  } else if (command === 'google') {
    // The list endpoint returns identities as null: use app_metadata.
    const google = (await allUsers()).filter((u) =>
      (u.app_metadata?.providers ?? [u.app_metadata?.provider]).includes(
        'google',
      ),
    )
    for (const u of google) log(`google user ${u.id} created ${u.created_at}`)
    log(`${google.length} user(s) with a Google identity`)
  } else {
    if (confirm !== ref)
      fail(`not confirmed: pass CONFIRM=${ref}; nothing deleted`)
    const res = await call(`/auth/v1/admin/users/${arg}`, { headers: admin() })
    if (res.status === 404) fail(`no user ${arg}; nothing deleted`)
    if (!res.ok) fail(`user lookup: HTTP ${res.status}; nothing deleted`)
    const user = await json(res)
    if (user?.id !== arg)
      fail('user lookup: malformed response; nothing deleted')
    const list = (xs) => xs.map((x) => x.trim().toLowerCase()).filter(Boolean)
    const designated =
      user.app_metadata?.smoke === true ||
      list(smokeIds).includes(arg) ||
      (typeof user.email === 'string' &&
        list(smokeEmails).includes(user.email.toLowerCase()))
    if (!designated)
      fail(`user ${arg} is not a designated smoke account; nothing deleted`)
    const del = await call(`/auth/v1/admin/users/${arg}`, {
      method: 'DELETE',
      headers: admin(),
    })
    if (!del.ok) fail(`delete: HTTP ${del.status}`)
    const check = await call(`/auth/v1/admin/users/${arg}`, {
      headers: admin(),
    })
    if (check.status !== 404)
      fail(`user ${arg} still answers HTTP ${check.status} after delete`)
    log(`deleted ${arg}; GET now returns 404`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const envFile =
    process.argv[4] ?? `${homedir()}/.config/expense-splitter/.env`
  try {
    if ((statSync(envFile).mode & 0o777) !== 0o600)
      throw new SmokeError(`${envFile} must be chmod 600`)
    await run(process.argv.slice(2, 4), {
      env: parseEnv(readFileSync(envFile, 'utf8')),
      ref: JSON.parse(readFileSync(`${repoRoot}supabase/targets.json`, 'utf8'))
        .production,
      fetch: globalThis.fetch,
      log: console.log,
      confirm: process.env.CONFIRM,
      smokeEmails: (process.env.SMOKE_EMAILS ?? '').split(','),
      smokeIds: (process.env.SMOKE_IDS ?? '').split(','),
    })
  } catch (e) {
    console.error(
      `smoke-auth-user: ${e instanceof SmokeError ? e.message : 'unexpected error (details hidden)'}`,
    )
    process.exit(1)
  }
}
