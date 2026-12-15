import { expect, type BrowserContext } from '@playwright/test'
import { cookieJarClient, DUMMY_CAPTCHA_TOKEN } from './auth'

/**
 * A fresh guest, seeded with FM's sample groups, as a browser would hold
 * it after /guest: its session cookies, plus the seeded group ids by
 * sample id (e.g. "grp_japan_2024"). Local stack only (cookieJarClient
 * refuses any other origin).
 */
export async function seededGuest() {
  const { client, cookies } = cookieJarClient()
  const signIn = await client.auth.signInAnonymously({
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  expect(signIn.error).toBeNull()
  const seeded = await client.rpc('seed_guest')
  expect(seeded.error).toBeNull()
  const groups = new Map<string, string>(
    (seeded.data as { group_id: string; sample_id: string }[]).map((g) => [
      g.sample_id,
      g.group_id,
    ]),
  )
  return { cookies: cookies(), groups }
}

export async function signInAs(
  context: BrowserContext,
  baseURL: string | undefined,
  cookies: { name: string; value: string }[],
) {
  await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL! })))
}
