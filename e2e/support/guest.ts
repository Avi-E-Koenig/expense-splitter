import { type BrowserContext, type Page, expect } from '@playwright/test'
import { cookieJarClient } from './auth'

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

/** Clicks a guest button and waits for the group page; returns its URL. */
export async function submit(page: Page, name: string | RegExp) {
  await (await readyButton(page, name)).click()
  await expect(page).toHaveURL(GROUP_URL)
  return page.url()
}
