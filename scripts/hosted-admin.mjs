#!/usr/bin/env node
// Admin calls for the hosted auth acceptance on staging (#75). Staging only
// (supabase/targets.json, and never the production ref), a secret key only,
// and only for release test addresses e2e+rel-<tag>@example.com. Nothing is emailed: generate_link returns the
// token hash the email would carry. Output is user ids and HTTP statuses,
// never the key or a token.
//
// Library: hostedAdmin({ url, key, targets, fetch }) for the Playwright
// spec (e2e-hosted/). CLI, run by the release workflow after the spec,
// success or not:
//   node scripts/hosted-admin.mjs cleanup <email>
//     deletes that user (this run's), and every e2e+rel-…@example.com user
//     that carries the admin-set marker app_metadata.acceptance = true and
//     is over an hour old (a run that died before its cleanup)
//   node scripts/hosted-admin.mjs cleanup --all-marked
//     by hand, while no release runs: every marked e2e+rel- user, any age
//   Each delete is GET-verified (404). A user without the marker is only
//   ever deleted by its exact address, so staging fixtures are safe even
//   if their address looks alike.
// Env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY.
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** A failure whose message is safe to print. Anything else is hidden. */
export class HostedError extends Error {}

export const TEST_EMAIL = /^e2e\+rel-[a-z0-9-]{1,60}@example\.com$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STALE_MS = 3_600_000
const PER_PAGE = 100

const fail = (msg) => {
  throw new HostedError(msg)
}

/**
 * @param {{
 *   url: string | undefined,
 *   key: string | undefined,
 *   targets: { staging?: string, production?: string },
 *   fetch: typeof globalThis.fetch,
 * }} opts
 */
export function hostedAdmin({ url, key, targets, fetch }) {
  const stagingRef = targets?.staging
  if (
    !/^[a-z0-9]{20}$/.test(stagingRef ?? '') ||
    stagingRef === targets?.production
  )
    fail('supabase/targets.json: no distinct staging ref; refusing')
  if (url !== `https://${stagingRef}.supabase.co`)
    fail('NEXT_PUBLIC_SUPABASE_URL is not staging: refusing')
  if (!/^sb_secret_[A-Za-z0-9_-]+$/.test(key ?? ''))
    fail('SUPABASE_SECRET_KEY is not a secret key')
  const headers = {
    apikey: key,
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
  }
  const call = async (path, init = {}) => {
    try {
      return await fetch(`${url}/auth/v1${path}`, {
        ...init,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      })
    } catch {
      fail(
        `${path.split('?')[0]}: request failed (network, timeout or redirect)`,
      )
    }
  }
  const body = async (res, what) => {
    try {
      return await res.json()
    } catch {
      fail(`${what}: malformed response (HTTP ${res.status})`)
    }
  }
  const testEmail = (email) => {
    if (!TEST_EMAIL.test(email ?? ''))
      fail('not a test address (e2e+<tag>@example.com): refusing')
  }

  async function link(type, email, password) {
    testEmail(email)
    const res = await call('/admin/generate_link', {
      method: 'POST',
      body: JSON.stringify({ type, email, ...(password ? { password } : {}) }),
    })
    if (!res.ok) fail(`generate_link ${type}: HTTP ${res.status}`)
    const j = await body(res, `generate_link ${type}`)
    const tokenHash = j?.hashed_token ?? j?.properties?.hashed_token
    const userId = j?.id ?? j?.user?.id
    if (typeof tokenHash !== 'string' || !tokenHash)
      fail(`generate_link ${type}: no token in the response`)
    if (!UUID.test(userId ?? ''))
      fail(`generate_link ${type}: no user id in the response`)
    return { userId, tokenHash }
  }

  async function allUsers() {
    const all = []
    for (let page = 1; ; page++) {
      const res = await call(`/admin/users?per_page=${PER_PAGE}&page=${page}`)
      if (!res.ok) fail(`user list: HTTP ${res.status}`)
      const users = (await body(res, 'user list'))?.users
      if (!Array.isArray(users)) fail('user list: malformed response')
      all.push(...users)
      if (users.length < PER_PAGE) return all
    }
  }

  return {
    /** Creates the user (unconfirmed) and returns the confirmation link's token hash. */
    async signupLink(email, password) {
      const created = await link('signup', email, password)
      // The marker that lets a later sweep delete this user (users can't
      // edit app_metadata). Without it, only this exact address can.
      const mark = await call(`/admin/users/${created.userId}`, {
        method: 'PUT',
        body: JSON.stringify({ app_metadata: { acceptance: true } }),
      })
      if (!mark.ok) fail(`acceptance marker: HTTP ${mark.status}`)
      return created
    },
    /** The password-reset link's token hash for an existing user. */
    recoveryLink: async (email) => (await link('recovery', email)).tokenHash,
    /**
     * Deletes `email`'s user, and marked test users over an hour old (or
     * of any age with allMarked); returns the deleted ids. Each delete is
     * GET-verified (404).
     * @param {{ email?: string, allMarked?: boolean, now?: number }} [opts]
     */
    async cleanup({ email, allMarked = false, now = Date.now() } = {}) {
      if (email !== undefined) testEmail(email)
      const doomed = (await allUsers()).filter(
        (u) =>
          typeof u?.email === 'string' &&
          TEST_EMAIL.test(u.email) &&
          UUID.test(u.id ?? '') &&
          (u.email === email ||
            (u.app_metadata?.acceptance === true &&
              (allMarked || now - Date.parse(u.created_at) > STALE_MS))),
      )
      const deleted = []
      for (const { id } of doomed) {
        const del = await call(`/admin/users/${id}`, { method: 'DELETE' })
        if (!del.ok && del.status !== 404)
          fail(`delete ${id}: HTTP ${del.status}`)
        const check = await call(`/admin/users/${id}`)
        if (check.status !== 404)
          fail(`user ${id} still answers HTTP ${check.status} after delete`)
        deleted.push(id)
      }
      return deleted
    },
  }
}

/**
 * The CLI: `cleanup <email>` or `cleanup --all-marked`.
 * @param {string[]} args
 * @param {{
 *   env: Record<string, string | undefined>,
 *   targets: { staging?: string, production?: string },
 *   fetch: typeof globalThis.fetch,
 *   log: (line: string) => void,
 *   now: number,
 * }} deps
 */
export async function runCli(
  [command, arg],
  { env, targets, fetch, log, now },
) {
  if (command !== 'cleanup' || !arg)
    fail('usage: hosted-admin.mjs cleanup <email | --all-marked>')
  const admin = hostedAdmin({
    url: env.NEXT_PUBLIC_SUPABASE_URL,
    key: env.SUPABASE_SECRET_KEY,
    targets,
    fetch,
  })
  const deleted = await admin.cleanup(
    arg === '--all-marked' ? { allMarked: true, now } : { email: arg, now },
  )
  for (const id of deleted) log(`deleted ${id}`)
  log(`cleanup: ${deleted.length} user(s) deleted`)
}

/** @returns {{ staging?: string, production?: string }} */
export function targetsFromRepo() {
  const file = fileURLToPath(
    new URL('../supabase/targets.json', import.meta.url),
  )
  return JSON.parse(readFileSync(file, 'utf8'))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await runCli(process.argv.slice(2), {
      env: process.env,
      targets: targetsFromRepo(),
      fetch: globalThis.fetch,
      log: console.log,
      now: Date.now(),
    })
  } catch (e) {
    console.error(
      `hosted-admin: ${e instanceof HostedError ? e.message : 'unexpected error (details hidden)'}`,
    )
    process.exit(1)
  }
}
