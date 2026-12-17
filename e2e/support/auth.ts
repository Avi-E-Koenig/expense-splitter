import { createServerClient } from '@supabase/ssr'
import { expect, test } from '@playwright/test'
import pg from 'pg'
import { assertLocalDbUrl } from '../../test/db/local-url'
import { assertLocalHttpOrigin } from '../../test/local-stack'

/**
 * Helpers for auth specs that need a local Supabase stack (E2E_SUPABASE=1,
 * plus NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY and MAILPIT_URL from
 * `supabase status -o env`). CI's stack job sets them; elsewhere these
 * specs skip.
 */
export const hasStack = process.env.E2E_SUPABASE === '1'

// Checked on use, before any request: a misconfigured run must never
// reach a hosted project.
const supabaseOrigin = () =>
  assertLocalHttpOrigin(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    'NEXT_PUBLIC_SUPABASE_URL',
  )
const mailpitOrigin = () =>
  assertLocalHttpOrigin(process.env.MAILPIT_URL, 'MAILPIT_URL')
// Never follow a redirect off the local stack.
const localFetch = (url: string) => fetch(url, { redirect: 'error' })
export const needsStack = () =>
  test.skip(!hasStack, 'needs a local Supabase stack (E2E_SUPABASE=1)')

// Cloudflare's test site key (always pass) yields this token; the local
// stack's test secret accepts it.
export const DUMMY_CAPTCHA_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'

export const uniqueEmail = (tag: string) =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`

/** A fresh random password for a throwaway test user. */
export const randomPassword = () => `pw-${crypto.randomUUID()}`

type Cookie = { name: string; value: string }

/**
 * A Supabase client that keeps its cookies in memory, like a browser
 * would: after signUp with the PKCE flow it holds the code verifier.
 */
export function cookieJarClient(initial: Cookie[] = []) {
  const jar = new Map<string, string>(initial.map((c) => [c.name, c.value]))
  const client = createServerClient(
    supabaseOrigin(),
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      global: {
        fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
      },
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (cookies) => {
          for (const { name, value } of cookies) {
            if (value) jar.set(name, value)
            else jar.delete(name)
          }
        },
      },
    },
  )
  const cookies = (): Cookie[] =>
    [...jar].map(([name, value]) => ({ name, value }))
  return { client, cookies }
}

/**
 * The local stack's `auth.site_url` (supabase/config.jsonc): our email
 * templates link to `{{ .SiteURL }}/auth/callback?token_hash=…`.
 */
export const LOCAL_SITE_URL = 'http://127.0.0.1:3000'

/**
 * The first link in the newest email to `to` whose href contains `part`.
 * The link must point at the local stack's Supabase or its site URL, or
 * the test fails before navigating.
 */
export async function emailLink(to: string, part: string) {
  const mailpit = mailpitOrigin()
  let id: string | undefined
  await expect
    .poll(
      async () => {
        const res = await localFetch(
          `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        )
        id = (await res.json()).messages?.[0]?.ID
        return id
      },
      { timeout: 10_000 },
    )
    .toBeTruthy()
  const message = await (
    await localFetch(`${mailpit}/api/v1/message/${id}`)
  ).json()
  const hrefs = [...(message.HTML as string).matchAll(/href="([^"]+)"/g)].map(
    (m) => m[1].replaceAll('&amp;', '&'),
  )
  const link = hrefs.find((h) => h.includes(part))
  expect(link, `a link containing ${part}`).toBeTruthy()
  const url = new URL(link!)
  const allowed = [supabaseOrigin(), LOCAL_SITE_URL]
  expect(allowed, 'email link origin').toContain(url.origin)
  return url
}

/** How many emails Mailpit holds for `to`. */
export async function emailCount(to: string) {
  const res = await localFetch(
    `${mailpitOrigin()}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
  )
  return ((await res.json()).messages ?? []).length as number
}

/** The plain text of the newest email to `to`. */
export async function emailText(to: string) {
  const mailpit = mailpitOrigin()
  let id: string | undefined
  await expect
    .poll(
      async () => {
        const res = await localFetch(
          `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        )
        id = (await res.json()).messages?.[0]?.ID
        return id
      },
      { timeout: 10_000 },
    )
    .toBeTruthy()
  const message = await (
    await localFetch(`${mailpit}/api/v1/message/${id}`)
  ).json()
  return (message.Text as string).replace(/\s+/g, ' ')
}

/** The token hash in the newest email to `to`, whatever the link's form. */
export async function emailTokenHash(to: string) {
  const url = await emailLink(to, 'token')
  const hash =
    url.searchParams.get('token_hash') ?? url.searchParams.get('token')
  expect(hash, 'a token hash in the email link').toBeTruthy()
  return hash!
}

/**
 * A confirmed account, signed in: its session cookies (as a browser that
 * opened the confirmation link would hold them) and its email.
 */
export async function signedInAccount(
  tag: string,
  {
    password = randomPassword(),
    data,
  }: {
    password?: string
    /** user_metadata: it rides in the JWT, so a large one chunks the cookie. */
    data?: Record<string, unknown>
  } = {},
) {
  const email = uniqueEmail(tag)
  const { client, cookies } = cookieJarClient()
  const { error } = await client.auth.signUp({
    email,
    password,
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN, data },
  })
  expect(error).toBeNull()
  const verified = await client.auth.verifyOtp({
    token_hash: await emailTokenHash(email),
    type: 'signup',
  })
  expect(verified.error).toBeNull()
  return { email, password, cookies: cookies() }
}

// @supabase/ssr's cookie format: "base64-" + base64url(JSON session),
// split into name.0, name.1, … past 3180 characters.
const SESSION_COOKIE = /^(sb-.+-auth-token)(?:\.(\d+))?$/
const CHUNK = 3180

/** The session stored in a set of cookies, decoded. */
export function readSession(cookies: Cookie[]) {
  const parts = cookies
    .map((c) => ({ c, m: SESSION_COOKIE.exec(c.name) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m![2] ?? 0) - Number(b.m![2] ?? 0))
  if (!parts.length) return null
  const raw = parts.map((x) => x.c.value).join('')
  const json = Buffer.from(raw.replace(/^base64-/, ''), 'base64url').toString()
  return {
    name: parts[0].m![1],
    chunks: parts.map((x) => x.c.name),
    session: JSON.parse(json) as {
      access_token: string
      refresh_token: string
      expires_at: number
      user: { id: string; email?: string }
    },
  }
}

/**
 * The same session with its expiry moved into the past, as cookies to
 * add: the next server read must refresh it with the refresh token.
 */
export function expiredSessionCookies(cookies: Cookie[]) {
  const stored = readSession(cookies)
  if (!stored) throw new Error('no session cookie')
  const value =
    'base64-' +
    Buffer.from(
      JSON.stringify({
        ...stored.session,
        expires_at: Math.floor(Date.now() / 1000) - 60,
      }),
    ).toString('base64url')
  const chunks: Cookie[] = []
  for (let i = 0; i * CHUNK < value.length; i++) {
    chunks.push({
      name: value.length > CHUNK ? `${stored.name}.${i}` : stored.name,
      value: value.slice(i * CHUNK, (i + 1) * CHUNK),
    })
  }
  return { cookies: chunks, replaces: stored.chunks }
}

/** Who Auth (not the cookie) says a set of session cookies belongs to. */
export async function identityOf(cookies: Cookie[]) {
  const { client } = cookieJarClient(cookies)
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) return null
  return {
    id: data.user.id,
    email: data.user.email ?? null,
    guest: data.user.is_anonymous ?? false,
  }
}

/** The account's email per Auth, or null (signed out, or a guest). */
export async function userOf(cookies: Cookie[]) {
  return (await identityOf(cookies))?.email ?? null
}

/** A guest (anonymous) session's cookies and user id. */
export async function guestSession() {
  const { client, cookies } = cookieJarClient()
  const { data, error } = await client.auth.signInAnonymously({
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  expect(error).toBeNull()
  return { id: data.user!.id, cookies: cookies() }
}

/**
 * Supabase's own verify endpoint for a token hash: what the default
 * templates link to. With a PKCE hash it redirects with a ?code=.
 */
export function supabaseVerifyUrl(
  tokenHash: string,
  redirectTo: string,
  type: 'signup' | 'recovery' | 'email_change' = 'signup',
) {
  const url = new URL('/auth/v1/verify', supabaseOrigin())
  url.search = new URLSearchParams({
    token: tokenHash,
    type,
    redirect_to: redirectTo,
  }).toString()
  return url.href
}

/**
 * The app link (`/auth/callback?token_hash=…&type=…`) from the newest
 * email to `to`, as a path: open it on the server under test, which runs
 * on another port than the stack's site URL.
 */
export async function appEmailLink(to: string, type: string) {
  const url = await emailLink(to, '/auth/callback?token_hash=')
  expect(url.origin).toBe(LOCAL_SITE_URL)
  expect(url.searchParams.get('type')).toBe(type)
  return url.pathname + url.search
}

/** Specs that touch the database directly also need DB_URL (local only). */
export const needsDb = () =>
  test.skip(!process.env.DB_URL, 'needs DB_URL for the local stack')

/**
 * Backdates the session behind these cookies by two days, past Auth's
 * window for changing a password without reauthentication.
 */
export async function ageSession(cookies: Cookie[]) {
  const stored = readSession(cookies)
  if (!stored) throw new Error('no session cookie')
  const claims = JSON.parse(
    Buffer.from(
      stored.session.access_token.split('.')[1],
      'base64url',
    ).toString(),
  ) as { session_id: string }
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
  })
  await client.connect()
  try {
    const { rowCount } = await client.query(
      "update auth.sessions set created_at = now() - interval '2 days' where id = $1",
      [claims.session_id],
    )
    expect(rowCount).toBe(1)
  } finally {
    await client.end()
  }
}

/** The 6-digit code in the newest email to `to` (reauthentication). */
export async function emailCode(to: string, after: number) {
  const mailpit = mailpitOrigin()
  let code: string | undefined
  await expect
    .poll(
      async () => {
        const res = await localFetch(
          `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        )
        const newest = (await res.json()).messages?.[0]
        if (!newest || Date.parse(newest.Created) < after) return undefined
        const message = await (
          await localFetch(`${mailpit}/api/v1/message/${newest.ID}`)
        ).json()
        code = /\b(\d{6})\b/.exec(message.Text as string)?.[1]
        return code
      },
      { timeout: 10_000 },
    )
    .toBeTruthy()
  return code!
}

/** Whether a password signs this email in (at the API, with CAPTCHA). */
export async function passwordWorks(email: string, password: string) {
  const { client } = cookieJarClient()
  const { error } = await client.auth.signInWithPassword({
    email,
    password,
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  return !error
}
