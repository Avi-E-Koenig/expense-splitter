import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs, type Guest } from './support/guest'

// #27: the settings page. Each test is a fresh seeded guest: saving
// changes that user's profile, which every page they open then follows.
// The profiles schema (#109) is required: no test skips without it. The
// "can't be saved yet" fallback is a server-side read, which page.route
// can't reach; it is unit-tested (lib/preferences/read.test.ts and the
// form's disabled state). Chromium only: these write.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

async function openSettings(page: Page, baseURL: string | undefined) {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  // The schema is there: the form can save.
  await expect(
    page.getByRole('button', { name: 'Save settings' }),
  ).toBeEnabled()
  return guest
}

async function save(page: Page) {
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.locator('form').getByRole('status')).toHaveText(
    'Settings saved.',
  )
}

const japan = (guest: Guest) => `/groups/${guest.groups.grp_japan_2024}`

test('is reached from the group sidebar, and signed out it asks to sign in', async ({
  page,
  baseURL,
}) => {
  await page.goto('/settings')
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings$/)

  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto(japan(guest))
  await page
    .getByRole('navigation', { name: 'Groups' })
    .getByRole('link', { name: 'Settings' })
    .click()
  await expect(page).toHaveTitle('Settings · Expense Splitter')
})

test('a number format applies to every amount, server and client', async ({
  page,
  baseURL,
}) => {
  const guest = await openSettings(page, baseURL)
  // Each choice shows a sample of itself.
  const german = page.getByRole('radio', { name: /^1\.234,56/ })
  await expect(german.locator('xpath=..')).toContainText(/1\.234,56\s\$/)
  await german.check()
  await save(page)

  await page.goto(japan(guest))
  await expect(
    page.getByRole('region', { name: 'Your balance' }),
  ).toContainText(/\+216,46\s\$/)
  await page.locator('#add-expense-button').click()
  await page.getByLabel('Amount', { exact: true }).fill('4000')
  await expect(
    page.getByRole('region', { name: 'Split preview' }),
  ).toContainText(/1\.000,00\s\$/)

  // Saved: a reload shows the choice.
  await page.goto('/settings')
  await expect(page.getByRole('radio', { name: /^1\.234,56/ })).toBeChecked()
})

test('the default currency preselects new groups; it can be cleared', async ({
  page,
  baseURL,
}) => {
  await openSettings(page, baseURL)
  await page.getByLabel('Default currency').selectOption('EUR')
  await save(page)
  await page.goto('/groups/new')
  await expect(page.getByLabel('Currency')).toHaveValue('EUR')

  await page.goto('/settings')
  await page.getByLabel('Default currency').selectOption('')
  await save(page)
  await page.goto('/groups/new')
  await expect(page.getByLabel('Currency')).toHaveValue('USD')
})

test('the theme is saved to the profile and follows to a new device', async ({
  page,
  baseURL,
  browser,
}) => {
  const guest = await openSettings(page, baseURL)
  await page.getByRole('radio', { name: 'Dark' }).check()
  await save(page)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

  // A new device: same account, nothing in its storage yet.
  const other = await browser.newContext()
  const second = await other.newPage()
  await signInAs(other, baseURL, guest)
  await second.goto(japan(guest))
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'dark')

  // The header's toggle there saves too: back on the first device, a new
  // session picks it up.
  await second.getByRole('button', { name: 'Dark theme' }).click()
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'light')
  // An ordinary reload there (same tab, storage untouched) picks it up.
  await expect
    .poll(async () => {
      await page.reload()
      return page.locator('html').getAttribute('data-theme')
    })
    .toBe('light')
  await other.close()
})

test("no profile yet: the form shows this device's theme, and saving keeps it", async ({
  page,
  baseURL,
}) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  // Chosen on this device before any profile row exists.
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('theme', 'dark'))
  await page.goto('/settings')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
  // Only the currency is edited: the first save keeps Dark.
  await page.getByLabel('Default currency').selectOption('EUR')
  await save(page)
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  // And a new device gets it from the profile.
  await page.context().clearCookies()
  await page.evaluate(() => localStorage.clear())
  await signInAs(page.context(), baseURL, guest)
  await page.goto(japan(guest))
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test("a refused value is announced and focuses that field's control", async ({
  page,
  baseURL,
}) => {
  await openSettings(page, baseURL)
  await page.getByRole('radio', { name: 'Dark' }).check()
  // Forge the server action's argument: the real server refuses it.
  await page.route('**/settings', async (route) => {
    const body = route.request().postData()
    if (route.request().method() !== 'POST' || !body?.includes('"p_theme"')) {
      return route.fallback()
    }
    await route.continue({
      postData: body.replace('"p_theme":"dark"', '"p_theme":"neon"'),
    })
  })
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.locator('form').getByRole('alert')).toHaveText(
    "That theme isn't one of the choices.",
  )
  const dark = page.getByRole('radio', { name: 'Dark' })
  await expect(dark).toBeEnabled()
  await expect(dark).toBeFocused()
  await expect(dark).toHaveAccessibleDescription(
    /theme isn.t one of the choices/,
  )
})

test('works from the keyboard alone', async ({ page, baseURL }) => {
  await openSettings(page, baseURL)
  await page.getByLabel('Default currency').focus()
  // Into the number formats: arrows move the choice.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('radio', { name: /^Automatic/ })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('radio', { name: /^1,234\.56/ })).toBeChecked()
  // On to the theme, then the button.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('radio', { name: /^System/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('button', { name: 'Save settings' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('form').getByRole('status')).toHaveText(
    'Settings saved.',
  )
})
