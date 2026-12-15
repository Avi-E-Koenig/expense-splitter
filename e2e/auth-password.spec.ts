import { type Page, expect, test } from '@playwright/test'
import {
  ageSession,
  appEmailLink,
  emailCode,
  expiredSessionCookies,
  needsDb,
  needsStack,
  passwordWorks,
  randomPassword,
  signedInAccount,
  supabaseVerifyUrl,
} from './support/auth'

// /update-password against real GoTrue (GPT on #52, items 1, 2 and 9):
// bound to the account shown, secure_password_change with a code.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

async function fillNewPassword(page: Page, password: string) {
  await page.getByLabel('New password', { exact: true }).fill(password)
  await page.getByLabel('Repeat the new password').fill(password)
}
const save = (page: Page) =>
  page.getByRole('button', { name: 'Save password' }).click()

test('another account signed in by the submit: nothing changes', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('pw-tab-a')
  const b = await signedInAccount('pw-tab-b')
  await context.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
  await page.goto('/update-password')
  await expect(page.getByRole('main').getByText(a.email)).toBeVisible()

  // Another tab signs in as B.
  await context.clearCookies()
  await context.addCookies(b.cookies.map((c) => ({ ...c, url: baseURL! })))
  const attempt = randomPassword()
  await fillNewPassword(page, attempt)
  await save(page)
  await expect(page.getByText(/changed since this page opened/)).toBeVisible()
  expect(await passwordWorks(a.email, a.password)).toBe(true)
  expect(await passwordWorks(b.email, b.password)).toBe(true)
  expect(await passwordWorks(b.email, attempt)).toBe(false)
})

test('an expired session on /update-password is refreshed, not lost', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('pw-expired')
  await context.addCookies(
    expiredSessionCookies(a.cookies).cookies.map((c) => ({
      ...c,
      url: baseURL!,
    })),
  )
  await page.goto('/update-password')
  await expect(page).toHaveURL(`${baseURL}/update-password`)
  await expect(page.getByRole('main').getByText(a.email)).toBeVisible()
  const password = randomPassword()
  await fillNewPassword(page, password)
  await save(page)
  await expect(page.getByText('Your password is updated.')).toBeVisible()
  expect(await passwordWorks(a.email, password)).toBe(true)
  expect(await passwordWorks(a.email, a.password)).toBe(false)
})

test.describe('an old session needs a code (secure_password_change)', () => {
  test.beforeEach(needsDb)

  test('Auth emails a code; with it the password changes', async ({
    page,
    context,
    baseURL,
  }) => {
    const a = await signedInAccount('pw-reauth')
    await ageSession(a.cookies)
    await context.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
    await page.goto('/update-password')

    const password = randomPassword()
    await fillNewPassword(page, password)
    const asked = Date.now()
    await save(page)
    await expect(page.getByText(/we emailed you a 6-digit code/)).toBeVisible()
    expect(await passwordWorks(a.email, password)).toBe(false)

    // The passwords stay filled in: only the code is new.
    await expect(page.getByLabel('New password', { exact: true })).toHaveValue(
      password,
    )
    await page.getByLabel('Code from the email').fill('000000')
    await save(page)
    await expect(page.getByText(/That code is wrong/)).toBeVisible()

    await page
      .getByLabel('Code from the email')
      .fill(await emailCode(a.email, asked - 1000))
    await save(page)
    await expect(page.getByText('Your password is updated.')).toBeVisible()
    expect(await passwordWorks(a.email, password)).toBe(true)
    expect(await passwordWorks(a.email, a.password)).toBe(false)
  })
})

test('after a template rollback, Supabase’s own reset link still lands on /update-password', async ({
  page,
  baseURL,
}) => {
  // The reset form passes redirectTo, which the default template's
  // /auth/v1/verify link uses. The browser holds the PKCE verifier the
  // action set, so the callback exchanges the code.
  const a = await signedInAccount('pw-rollback')
  await page.goto('/forgot-password')
  await page.getByLabel('Email').fill(a.email)
  const button = page.getByRole('button', { name: 'Send reset link' })
  await expect(button).toBeEnabled({ timeout: 15_000 })
  await button.click()
  await expect(page.getByText(/If an account exists/)).toBeVisible()

  const link = new URL(await appEmailLink(a.email, 'recovery'), baseURL)
  const hash = link.searchParams.get('token_hash')!
  expect(hash).toMatch(/^pkce_/)
  await page.goto(
    supabaseVerifyUrl(hash, `${baseURL}/auth/callback`, 'recovery'),
  )
  await expect(page).toHaveURL(`${baseURL}/update-password`)
  await expect(page.getByRole('main').getByText(a.email)).toBeVisible()
})
