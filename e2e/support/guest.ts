import { readFileSync } from 'node:fs'
import { type BrowserContext, type Page, expect } from '@playwright/test'
import { cookieJarClient, DUMMY_CAPTCHA_TOKEN } from './auth'
import { seededGroups, valid } from '../../test/body'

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
  /**
   * Guests the write specs (add expense, #8) may change: one per test, so
   * nothing they save shows up in the read-only specs' groups.
   */
  writers: Guest[]
  /** Guests the edit/delete specs (#11) change: one per test. */
  editors: Guest[]
  /** The same for the settle spec (#9): one per test. */
  settlers: Guest[]
  splitters: Guest[]
  /** The multi-currency spec (#12): one per test. */
  fxers: Guest[]
  rebasers: Guest[]
  /** The paging spec (#166): one per test. */
  pagers: Guest[]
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
    valid('seed_guest', seeded.data, seededGroups).map((g) => [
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

/** Who Auth (getUser, not the cookie) says a browser context is signed in as. */
export async function identityOf(context: BrowserContext) {
  const cookies = (await context.cookies()).map(({ name, value }) => ({
    name,
    value,
  }))
  const { client } = cookieJarClient(cookies)
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) return null
  return {
    id: data.user.id,
    anonymous: data.user.is_anonymous === true,
    email: data.user.email ?? null,
  }
}

export const GROUP_URL = /\/groups\/[0-9a-f-]{36}$/
// The real Turnstile script issues the test token; it can take a while.
export const TOKEN_WAIT = { timeout: 20_000 }

/** The named guest button once Turnstile has issued a token. */
export async function readyButton(page: Page, name: string | RegExp) {
  const button = page.getByRole('button', { name })
  await expect(button).toBeEnabled(TOKEN_WAIT)
  return button
}

/**
 * Opens /guest with nobody signed in: the demo starts by itself once
 * Turnstile issues a token (#167). Waits for the group page; returns its URL.
 */
export async function startDemo(page: Page) {
  await page.goto('/guest')
  await expect(page).toHaveURL(GROUP_URL, TOKEN_WAIT)
  return page.url()
}

/** Clicks a guest button and waits for the group page; returns its URL. */
export async function submit(page: Page, name: string | RegExp) {
  await (await readyButton(page, name)).click()
  await expect(page).toHaveURL(GROUP_URL)
  return page.url()
}
