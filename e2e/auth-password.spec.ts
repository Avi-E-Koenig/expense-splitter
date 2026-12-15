import AxeBuilder from '@axe-core/playwright'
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
  // The typed passwords are gone, and the form can't be sent again.
  await expect(page.getByLabel('New password', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Repeat the new password')).toHaveValue('')
  await expect(
    page.getByRole('button', { name: 'Save password' }),
  ).toBeDisabled()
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

  test('Auth emails a code; the step survives errors and a resend; then it saves', async ({
    page,
    context,
    baseURL,
  }) => {
    // A fake clock: the resend button waits a minute.
    await page.clock.install()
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
    const firstCode = await emailCode(a.email, asked - 1000)
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(violations).toEqual([])

    // The passwords stay filled in: only the code is new.
    await expect(page.getByLabel('New password', { exact: true })).toHaveValue(
      password,
    )
    const code = page.getByLabel('Code from the email')
    // Half the resend wait passes, then two failed submits: they must not
    // restart it (it runs from the last email).
    await page.clock.fastForward(30_000)
    await code.fill('000000')
    await save(page)
    await expect(page.getByText(/That code is wrong/)).toBeVisible()

    // A password mistake on the code step keeps the code field.
    await page.getByLabel('Repeat the new password').fill('something-else-1')
    await save(page)
    await expect(page.getByText(/don’t match/)).toBeVisible()
    await expect(code).toBeVisible()
    await page.getByLabel('Repeat the new password').fill(password)

    // A new code, after the wait; only the newest works.
    const resend = page.getByRole('button', { name: 'Send a new code' })
    await expect(resend).toBeDisabled()
    await page.clock.fastForward(31_000)
    // Auth's own limit is real time: one email a second locally
    // (auth.email.max_frequency); production uses smtp_max_frequency.
    await new Promise((r) => setTimeout(r, 1_100))
    await expect(resend).toBeEnabled()
    const resent = Date.now()
    await resend.click()
    await expect(page.getByText(/We emailed you a new code/)).toBeVisible()
    await expect(resend).toBeDisabled()
    const newCode = await emailCode(a.email, resent - 1000)
    expect(newCode).not.toBe(firstCode)

    await code.fill(firstCode)
    await save(page)
    await expect(page.getByText(/That code is wrong/)).toBeVisible()

    await code.fill(newCode)
    await save(page)
    await expect(page.getByText('Your password is updated.')).toBeVisible()
    // Saved: the passwords are cleared from the page.
    await expect(page.getByLabel('New password', { exact: true })).toHaveValue(
      '',
    )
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

test.describe('a failed request on the code step', () => {
  test.beforeEach(needsDb)

  test('a 503 instead of the action’s answer keeps the step; the retry saves', async ({
    page,
    context,
    baseURL,
  }) => {
    const a = await signedInAccount('pw-503')
    await ageSession(a.cookies)
    await context.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
    await page.goto('/update-password')
    const password = randomPassword()
    await fillNewPassword(page, password)
    const asked = Date.now()
    await save(page)
    await expect(page.getByText(/we emailed you a 6-digit code/)).toBeVisible()
    const code = await emailCode(a.email, asked - 1000)
    await page.getByLabel('Code from the email').fill(code)

    // What the proxy answers while Auth can't be asked.
    await page.route('**/update-password', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 503,
            contentType: 'text/html',
            body: '<p>We couldn’t check your sign-in just now.</p>',
          })
        : route.continue(),
    )
    await save(page)
    await expect(page.getByText(/couldn’t reach the server/)).toBeVisible()
    await expect(page.getByLabel('Code from the email')).toHaveValue(code)
    await expect(page.getByLabel('New password', { exact: true })).toHaveValue(
      password,
    )

    await page.unroute('**/update-password')
    await save(page)
    await expect(page.getByText('Your password is updated.')).toBeVisible()
    expect(await passwordWorks(a.email, password)).toBe(true)
  })
})
