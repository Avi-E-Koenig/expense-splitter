import { createServerClient } from '@supabase/ssr'
import { expect, test } from '@playwright/test'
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
export function cookieJarClient() {
  const jar = new Map<string, string>()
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
 * The first link in the newest email to `to` whose href contains `part`.
 * The link must point at the local stack's Supabase or at `appOrigin`
 * (the server under test), or the test fails before navigating.
 */
export async function emailLink(to: string, part: string, appOrigin?: string) {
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
  const allowed = [supabaseOrigin(), appOrigin].filter(Boolean)
  expect(allowed, 'email link origin').toContain(url.origin)
  return url
}
