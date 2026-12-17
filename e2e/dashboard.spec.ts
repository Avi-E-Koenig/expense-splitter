import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import {
  GROUP_URL,
  dashboardGuests,
  identityOf,
  TOKEN_WAIT,
  signInAs,
  type Guest,
} from './support/guest'

// #25: the read-only group dashboard, as the seeded guests that
// dashboard.setup.ts created (shared: nothing here writes).

test.beforeEach(needsStack)

async function openGroup(
  page: Page,
  baseURL: string | undefined,
  guest: Guest,
  sample = 'grp_japan_2024',
) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups[sample]}`)
}

test('landing → dashboard: one click opens a new demo on Trip to Japan', async ({
  page,
  context,
}) => {
  // The real flow (#7, #167): "Try as guest", then on /guest the Turnstile
  // test token, anonymous sign-in, seed and redirect with no other click.
  // A fresh guest of its own: its groups are counted per user.
  await page.goto('/')
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Try as guest' })
    .click()
  await expect(page).toHaveURL(GROUP_URL, TOKEN_WAIT)
  const guest = await identityOf(context)
  expect(guest?.anonymous).toBe(true)

  await expect(page).toHaveTitle('Trip to Japan · Expense Splitter')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Groups' })
  // The five sample groups, then New group (#16), Settings (#27) and, for
  // a guest, the sidebar note's Save your demo (#18 part C).
  await expect(nav.getByRole('link')).toHaveCount(8)
  await expect(nav.getByRole('link').nth(5)).toHaveAccessibleName('New group')
  await expect(nav.getByRole('link').nth(6)).toHaveAccessibleName('Settings')
  await expect(nav.getByRole('link').last()).toHaveAccessibleName(
    'Save your demo',
  )
  await expect(
    nav.getByRole('link', { name: /Trip to Japan/ }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByRole('region', { name: 'Your balance' }),
  ).toContainText('+$216.46')
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByRole('listitem'),
  ).toHaveCount(15)
})

test('Trip to Japan: title, position first, activity', async ({
  page,
  baseURL,
}) => {
  await openGroup(page, baseURL, dashboardGuests().owner)

  await expect(page).toHaveTitle('Trip to Japan · Expense Splitter')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()

  const nav = page.getByRole('navigation', { name: 'Groups' })
  await expect(
    nav.getByRole('link', { name: /Trip to Japan/ }),
  ).toHaveAttribute('aria-current', 'page')
  // Newest group first.
  await expect(nav.getByRole('link').first()).toContainText('Trip to Japan')

  const card = page.getByRole('region', { name: 'Your balance' })
  await expect(card).toContainText('You are owed')
  // preview.jpg says +$216.47; the exact figure is 1,123.04 paid -
  // 756.58 share - 150.00 received = 216.46 (the mockup is a cent off).
  await expect(card).toContainText('+$216.46')
  await expect(card).toContainText('You paid$1,123.04')
  await expect(card).toContainText('Your share$756.58')

  // Closed rows' split lists are hidden, so these are the 15 rows.
  const rows = page
    .getByRole('region', { name: 'Activity' })
    .getByRole('listitem')
  await expect(rows).toHaveCount(15)
  // Newest first; a foreign expense shows original and converted.
  await expect(rows.first()).toContainText('Convenience store runs')
  await expect(rows.first()).toContainText('¥8,340')
  await expect(rows.first()).toContainText('≈ $55.88')
  // The JPY settlement, distinct from expenses.
  await expect(rows.nth(1)).toContainText('Sam Rivera paid Taylor Kim')
  await expect(rows.nth(1)).toContainText('Settlement')
  await expect(rows.nth(1)).toContainText('¥8,500')
})

test('Trip to Japan: charts after activity, expenses only, PNG export', async ({
  page,
  baseURL,
}) => {
  await openGroup(page, baseURL, dashboardGuests().owner)
  const charts = page.getByRole('region', { name: 'Spending' })
  await expect(charts.getByRole('figure')).toHaveCount(3)
  // After activity in reading order (spec #1).
  const order = await page
    .getByRole('heading', { level: 2 })
    .evaluateAll((hs) => hs.map((h) => h.textContent))
  expect(order.indexOf('Spending')).toBeGreaterThan(order.indexOf('Activity'))

  // 13 expenses; the two settlements are not spending.
  await expect(
    charts.getByRole('figure', { name: 'Spending over time' }),
  ).toContainText('across 13 expenses')
  // Paid vs share agrees with the balance card to the cent.
  const bars = charts.getByRole('group', { name: 'Paid and share per member' })
  await expect(
    bars.getByRole('img', { name: 'Alex Chen, Paid $1,123.04' }),
  ).toHaveCount(1)
  await expect(
    bars.getByRole('img', { name: 'Alex Chen, Share $756.58' }),
  ).toHaveCount(1)

  const downloading = page.waitForEvent('download')
  await charts
    .getByRole('button', { name: 'Export PNG: Spending over time' })
    .click()
  expect((await downloading).suggestedFilename()).toMatch(
    /^trip-to-japan_spending-over-time_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.png$/,
  )
})

test('an expense opens and closes with the keyboard', async ({
  page,
  baseURL,
}) => {
  await openGroup(page, baseURL, dashboardGuests().owner)

  const castle = page.locator('summary', { hasText: 'Osaka Castle entry' })
  const details = page.locator('details', { has: castle })
  // Streamed content arrives in a hidden container and is revealed a
  // moment later; focus() on it before then does nothing.
  await expect(castle).toBeVisible()
  await castle.focus()
  await expect(castle).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('open', '')
  await expect(details).toContainText('Not in this split: Taylor Kim')
  await page.keyboard.press('Space')
  await expect(details).not.toHaveAttribute('open')
  await expect(castle).toBeFocused()
})

test('$0 shares are shown', async ({ page, baseURL }) => {
  await openGroup(page, baseURL, dashboardGuests().owner, 'grp_camping')
  const gas = page.locator('details', { hasText: 'Gas for the drive' })
  await gas.locator('summary').click()
  await expect(gas).toContainText(/Jake Foster \(you\)\s*\$0\.00/)
})

test('switching groups by keyboard keeps focus on the chosen link', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openGroup(page, baseURL, dashboardGuests().owner)

  const nav = page.getByRole('navigation', { name: 'Groups' })
  const camping = nav.getByRole('link', { name: /Camping Weekend/ })
  await camping.focus()
  await expect(camping).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveTitle('Camping Weekend · Expense Splitter')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Camping Weekend' }),
  ).toBeVisible()
  await expect(camping).toHaveAttribute('aria-current', 'page')
  await expect(
    nav.getByRole('link', { name: /Trip to Japan/ }),
  ).not.toHaveAttribute('aria-current')
  await expect(camping).toBeFocused()
})

test('the group list folds behind a button on mobile', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await openGroup(page, baseURL, dashboardGuests().owner)

  const toggle = page.getByRole('button', { name: /Groups:\s*Trip to Japan/ })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('link', { name: /Apartment 4B/ })).toBeHidden()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: /Apartment 4B/ }).click()
  await expect(page).toHaveTitle('Apartment 4B · Expense Splitter')
  // Choosing a group closes the list again.
  await expect(
    page.getByRole('button', { name: /Groups:\s*Apartment 4B/ }),
  ).toHaveAttribute('aria-expanded', 'false')
})

test('mobile: choosing a group by keyboard returns focus to the list button', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await openGroup(page, baseURL, dashboardGuests().owner)

  const toggle = page.getByRole('button', { name: /Groups:/ })
  await expect(toggle).toBeVisible()
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const camping = page.getByRole('link', { name: /Camping Weekend/ })
  await camping.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveTitle('Camping Weekend · Expense Splitter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('Camping Weekend')
  // Not lost on the now-hidden link.
  await expect(toggle).toBeFocused()
})

test('an upper-case group id opens the same group', async ({
  page,
  baseURL,
}) => {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024.toUpperCase()}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('navigation', { name: 'Groups' })
      .getByRole('link', { name: /Trip to Japan/ }),
  ).toHaveAttribute('aria-current', 'page')
})

test("another user's group is not found", async ({ page, baseURL }) => {
  const { owner, stranger } = dashboardGuests()
  await signInAs(page.context(), baseURL, stranger)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  // The not-found page, streamed: the status is already 200 by the time
  // the Suspense boundary decides (as for #7's placeholder). noindex.
  await expect(page.getByText(/could not be found|404/i).first()).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Trip to Japan' }),
  ).toHaveCount(0)
})
