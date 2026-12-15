import { readFileSync } from 'node:fs'
import { expect, type BrowserContext } from '@playwright/test'
import { cookieJarClient, DUMMY_CAPTCHA_TOKEN } from './auth'

type Cookie = { name: string; value: string }

export interface Guest {
  userId: string
  cookies: Cookie[]
  /** Seeded group ids by sample id (e.g. "grp_japan_2024"). */
  groups: Record<string, string>
}

export interface DashboardGuests {
  /** Its groups also hold `extreme` (long names, the largest amount). */
  owner: Guest
  /** A second guest: none of the owner's groups are theirs. */
  stranger: Guest
}

/** Written by dashboard.setup.ts, read by the dashboard specs. */
export const DASHBOARD_GUESTS = 'e2e/.output/dashboard-guests.json'

export function dashboardGuests(): DashboardGuests {
  return JSON.parse(readFileSync(DASHBOARD_GUESTS, 'utf8'))
}

/**
 * A fresh guest, seeded with FM's sample groups, as a browser would hold
 * it after /guest. Local stack only (cookieJarClient refuses any other
 * origin).
 */
export async function seededGuest(): Promise<Guest> {
  const { client, cookies } = cookieJarClient()
  const signIn = await client.auth.signInAnonymously({
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  expect(signIn.error).toBeNull()
  const seeded = await client.rpc('seed_guest')
  expect(seeded.error).toBeNull()
  const groups = Object.fromEntries(
    (seeded.data as { group_id: string; sample_id: string }[]).map((g) => [
      g.sample_id,
      g.group_id,
    ]),
  )
  return { userId: signIn.data.user!.id, cookies: cookies(), groups }
}

export async function signInAs(
  context: BrowserContext,
  baseURL: string | undefined,
  guest: Guest,
) {
  await context.addCookies(guest.cookies.map((c) => ({ ...c, url: baseURL! })))
}
