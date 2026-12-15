#!/usr/bin/env node
// Production auth smoke helpers (#4). Values from the private env file are
// never printed; output is status codes, user ids and the test address.
//
// Usage: node scripts/smoke-auth-user.mjs <command> <email> [env-file]
//   signup <email>  public sign-up with the publishable key and a random
//                   throwaway password: Auth sends the verification email
//                   (the link is never followed, the account stays
//                   unconfirmed). Fails while CAPTCHA is on: that is check C.
//   find <email>    show whether a user with that address exists
//   delete <email|user-id>  delete that user with the secret key, then
//                   GET-verify that it is gone
//   google -        list users with a Google identity (id, created_at only):
//                   finds the OAuth smoke user to delete by id
// Default env file: ~/.config/expense-splitter/.env (chmod 600).
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'

const isId = (v) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v ?? '')
const [command, email, envFile = `${homedir()}/.config/expense-splitter/.env`] =
  process.argv.slice(2)
const fail = (msg) => {
  console.error(`smoke-auth-user: ${msg}`)
  process.exit(1)
}
if (
  !['signup', 'find', 'delete', 'google'].includes(command) ||
  !(
    /^[^@\s]+@[^@\s]+$/.test(email ?? '') ||
    isId(email) ||
    (command === 'google' && email === '-')
  )
)
  fail(
    'usage: smoke-auth-user.mjs <signup|find|delete|google> <email|user-id|-> [env-file]',
  )
if ((statSync(envFile).mode & 0o777) !== 0o600)
  fail(`${envFile} must be chmod 600`)

const env = {}
for (const line of readFileSync(envFile, 'utf8').split('\n')) {
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
  if (m) env[m[1]] = m[2]
}
const ref = JSON.parse(
  readFileSync(new URL('../supabase/targets.json', import.meta.url)),
).production
const url = `https://${ref}.supabase.co`
if (env.NEXT_PUBLIC_SUPABASE_URL !== url)
  fail('NEXT_PUBLIC_SUPABASE_URL is not the production API URL')
const admin = {
  apikey: env.SUPABASE_SECRET_KEY,
  authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`,
}

// The admin API has no lookup by email: page through the (small) user list.
async function allUsers() {
  const all = []
  for (let page = 1; ; page++) {
    const res = await fetch(
      `${url}/auth/v1/admin/users?per_page=100&page=${page}`,
      { headers: admin },
    )
    if (!res.ok) fail(`user list: HTTP ${res.status}`)
    const { users } = await res.json()
    all.push(...users)
    if (users.length < 100) return all
  }
}
async function findUser() {
  if (isId(email)) {
    const res = await fetch(`${url}/auth/v1/admin/users/${email}`, {
      headers: admin,
    })
    return res.ok ? res.json() : undefined
  }
  for (let page = 1; ; page++) {
    const res = await fetch(
      `${url}/auth/v1/admin/users?per_page=100&page=${page}`,
      { headers: admin },
    )
    if (!res.ok) fail(`user list: HTTP ${res.status}`)
    const { users } = await res.json()
    const hit = users.find(
      (u) => u.email?.toLowerCase() === email.toLowerCase(),
    )
    if (hit || users.length < 100) return hit
  }
}

if (command === 'signup') {
  const res = await fetch(`${url}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email,
      password: randomBytes(24).toString('base64url'),
    }),
  })
  const body = await res.json()
  // Report only the error code, never the whole body.
  if (!res.ok)
    fail(`sign-up: HTTP ${res.status} ${body.error_code ?? body.code ?? ''}`)
  console.log(
    `sign-up OK: user ${body.id ?? body.user?.id}, confirmation sent to ${email} at ${body.confirmation_sent_at}`,
  )
} else if (command === 'google') {
  const google = (await allUsers()).filter((u) =>
    // The list endpoint returns identities as null: use app_metadata.
    (u.app_metadata?.providers ?? [u.app_metadata?.provider]).includes(
      'google',
    ),
  )
  for (const u of google)
    console.log(`google user ${u.id} created ${u.created_at}`)
  console.log(`${google.length} user(s) with a Google identity`)
} else {
  const user = await findUser()
  if (command === 'find') {
    console.log(
      user
        ? `exists: ${user.id} (confirmed: ${Boolean(user.email_confirmed_at)})`
        : 'no such user',
    )
  } else {
    if (!user) fail(`no user with ${email}; nothing deleted`)
    const res = await fetch(`${url}/auth/v1/admin/users/${user.id}`, {
      method: 'DELETE',
      headers: admin,
    })
    if (!res.ok) fail(`delete: HTTP ${res.status}`)
    const check = await fetch(`${url}/auth/v1/admin/users/${user.id}`, {
      headers: admin,
    })
    if (check.status !== 404)
      fail(`user ${user.id} still answers HTTP ${check.status} after delete`)
    console.log(`deleted ${user.id}; GET now returns 404`)
  }
}
