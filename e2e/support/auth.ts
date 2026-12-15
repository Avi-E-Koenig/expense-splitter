import { createServerClient } from '@supabase/ssr'
import { expect, test } from '@playwright/test'

/**
 * Helpers for auth specs that need a local Supabase stack (E2E_SUPABASE=1,
 * plus NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY and MAILPIT_URL from
 * `supabase status -o env`). CI's stack job sets them; elsewhere these
 * specs skip.
 */
export const hasStack = process.env.E2E_SUPABASE === '1'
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
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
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

/** The first link in the newest email to `to` whose href contains `part`. */
export async function emailLink(to: string, part: string) {
  const mailpit = process.env.MAILPIT_URL!
  let id: string | undefined
  await expect
    .poll(
      async () => {
        const res = await fetch(
          `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        )
        id = (await res.json()).messages?.[0]?.ID
        return id
      },
      { timeout: 10_000 },
    )
    .toBeTruthy()
  const message = await (await fetch(`${mailpit}/api/v1/message/${id}`)).json()
  const hrefs = [...(message.HTML as string).matchAll(/href="([^"]+)"/g)].map(
    (m) => m[1].replaceAll('&amp;', '&'),
  )
  const link = hrefs.find((h) => h.includes(part))
  expect(link, `a link containing ${part}`).toBeTruthy()
  return new URL(link!)
}
