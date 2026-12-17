import { type Page, expect, test } from '@playwright/test'
import {
  DUMMY_CAPTCHA_TOKEN,
  appEmailLink,
  cookieJarClient,
  emailText,
  expiredSessionCookies,
  guestSession,
  identityOf,
  needsStack,
  randomPassword,
  readSession,
  signedInAccount,
  uniqueEmail,
} from './support/auth'

// Sessions against real GoTrue (#17, GPT item 10/6): identity checked
// server-side with getUser(), refresh of expired and chunked sessions,
// guests and accounts kept on a failed link, email change.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

type Cookie = { name: string; value: string }
const header = (page: Page) => page.getByRole('navigation', { name: 'Account' })

test('a chunked session cookie works and refreshes when expired', async ({
  page,
  context,
  baseURL,
}) => {
  // Large user_metadata rides in the JWT: the session cookie splits. (Far
  // larger, ~16 KB of cookies, would pass Node's request header limit.)
  const a = await signedInAccount('chunked', {
    data: { note: 'x'.repeat(1500) },
  })
  expect(readSession(a.cookies)!.chunks.length).toBeGreaterThan(1)
  const expired = expiredSessionCookies(a.cookies)
  expect(expired.cookies.length).toBeGreaterThan(1)
  await context.addCookies(
    expired.cookies.map((c) => ({ ...c, url: baseURL! })),
  )
  const before = readSession(expired.cookies)!.session

  await page.goto('/')
  await expect(header(page).getByText(a.email)).toBeVisible()
  const after = readSession(await context.cookies())!.session
  expect(after.refresh_token).not.toBe(before.refresh_token)
  expect((await identityOf(await context.cookies()))?.email).toBe(a.email)
})

test('a failed link leaves a signed-in account as it was', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('keep-account')
  await context.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
  const id = (await identityOf(a.cookies))!.id

  await page.goto('/auth/callback?code=not-a-real-code')
  await expect(page).toHaveURL(/\/sign-in\?error=link$/)
  await expect(page.getByText(/You’re still signed in as/)).toContainText(
    a.email,
  )
  expect((await identityOf(await context.cookies()))?.id).toBe(id)
})

test('a guest: "Save your demo" in the header (#18), a notice on sign-in, kept on a failed link', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await guestSession()
  await context.addCookies(
    guest.cookies.map((c: Cookie) => ({ ...c, url: baseURL! })),
  )
  await page.goto('/')
  await expect(
    header(page).getByRole('link', { name: 'Save your demo' }),
  ).toHaveAttribute('href', '/sign-up')
  // No sign-out for a guest: it would lose the demo for good.
  await expect(
    header(page).getByRole('button', { name: 'Sign out' }),
  ).toHaveCount(0)

  await page.goto('/auth/callback?code=not-a-real-code')
  await expect(page).toHaveURL(/\/sign-in\?error=link$/)
  await expect(page.getByText(/guest session/)).toBeVisible()
  const now = await identityOf(await context.cookies())
  expect(now).toMatchObject({ id: guest.id, guest: true })
})

test('a guest who opens a confirmation link can stay a guest', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await guestSession()
  await context.addCookies(
    guest.cookies.map((c: Cookie) => ({ ...c, url: baseURL! })),
  )
  const { client } = cookieJarClient()
  const email = uniqueEmail('guest-link')
  await client.auth.signUp({
    email,
    password: randomPassword(),
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  await page.goto(await appEmailLink(email, 'signup'))
  await expect(page.getByText(/guest session/)).toBeVisible()
  await page.getByRole('link', { name: 'Stay a guest' }).click()
  await expect(page).toHaveURL(`${baseURL}/`)
  expect(await identityOf(await context.cookies())).toMatchObject({
    id: guest.id,
    guest: true,
  })
})

test('email change: both addresses confirm through /auth/confirm', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('change-old')
  const id = (await identityOf(a.cookies))!.id
  const { client, cookies } = cookieJarClient(a.cookies)
  const newEmail = uniqueEmail('change-new')
  const { error } = await client.auth.updateUser({ email: newEmail })
  expect(error).toBeNull()
  await context.addCookies(cookies().map((c) => ({ ...c, url: baseURL! })))

  // The template's account branch names both addresses.
  expect(await emailText(newEmail)).toContain(
    `Confirm the change of your Expense Splitter email from ${a.email} to ${newEmail}.`,
  )

  // double_confirm_changes: a link to the old and to the new address.
  for (const to of [a.email, newEmail]) {
    await page.goto(await appEmailLink(to, 'email_change'))
    await expect(
      page.getByRole('heading', { name: 'Confirm your new email' }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Confirm' }).click()
    await expect(page).toHaveURL(`${baseURL}/groups/new`)
  }
  expect(await identityOf(await context.cookies())).toMatchObject({
    id,
    email: newEmail,
  })
})
