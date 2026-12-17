import { expect, test } from '@playwright/test'
import {
  DUMMY_CAPTCHA_TOKEN,
  cookieJarClient,
  emailTokenHash,
  expiredSessionCookies,
  needsStack,
  randomPassword,
  readSession,
  signedInAccount,
  uniqueEmail,
  userOf,
} from './support/auth'

// Server behaviour, not rendering: Chromium only, and each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

/** A sign-up whose confirmation link is not opened yet: its link path. */
async function pendingSignUp(tag: string) {
  const email = uniqueEmail(tag)
  const { client } = cookieJarClient()
  const { error } = await client.auth.signUp({
    email,
    password: randomPassword(),
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  expect(error).toBeNull()
  const hash = await emailTokenHash(email)
  return { email, link: `/auth/callback?token_hash=${hash}&type=signup` }
}

test('an expired session is refreshed and saved before /auth/confirm reads it', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('confirm-a')
  const expired = expiredSessionCookies(a.cookies)
  await context.addCookies(
    expired.cookies.map((c) => ({ ...c, url: baseURL! })),
  )
  const before = readSession(expired.cookies)!.session
  const b = await pendingSignUp('confirm-b')

  await page.goto(b.link)
  await expect(page.getByText(/You’re signed in as/)).toContainText(a.email)

  // The proxy refreshed the session and the browser kept the new tokens:
  // a dropped refresh would leave the used refresh token behind.
  const after = readSession(await context.cookies())!.session
  expect(after.refresh_token).not.toBe(before.refresh_token)
  expect(after.expires_at).toBeGreaterThan(Date.now() / 1000)
  expect(await userOf(await context.cookies())).toBe(a.email)
})

test('someone signs in after the page rendered: nothing is verified, the page asks again', async ({
  page,
  context,
  baseURL,
}) => {
  const b = await pendingSignUp('confirm-b')
  await page.goto(b.link)
  await expect(page.getByText(/You’re signed in as/)).toHaveCount(0)

  // Another tab signs in as A before the button is pressed.
  const a = await signedInAccount('confirm-a')
  await context.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
  await page.getByRole('button', { name: 'Confirm and sign in' }).click()
  await expect(page.getByText(/signed in here changed/)).toBeVisible()
  await expect(page.getByText(/You’re signed in as/)).toContainText(a.email)
  expect(await userOf(await context.cookies())).toBe(a.email)

  // A second, informed press confirms B.
  await page.getByRole('button', { name: 'Confirm and sign in' }).click()
  await expect(page).toHaveURL(`${baseURL}/groups/new`)
  expect(await userOf(await context.cookies())).toBe(b.email)
})

test('a session that expires before the press: the link’s account wins', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('confirm-a')
  await context.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
  const b = await pendingSignUp('confirm-b')
  await page.goto(b.link)
  await expect(page.getByText(/You’re signed in as/)).toContainText(a.email)

  // The proxy refreshes A on the POST and the action then signs in B, in
  // one response: B's cookies must be the ones the browser keeps.
  const expired = expiredSessionCookies(await context.cookies())
  await context.clearCookies()
  await context.addCookies(
    expired.cookies.map((c) => ({ ...c, url: baseURL! })),
  )
  await page.getByRole('button', { name: 'Confirm and sign in' }).click()
  await expect(page).toHaveURL(`${baseURL}/groups/new`)
  expect(await userOf(await context.cookies())).toBe(b.email)
})
