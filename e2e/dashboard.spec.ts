import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'

// #25: the read-only group dashboard, as a freshly seeded guest.

test.describe('group dashboard', () => {
  test.beforeEach(needsStack)

  test('Trip to Japan: title, position first, activity', async ({
    page,
    context,
    baseURL,
  }) => {
    const guest = await seededGuest()
    await signInAs(context, baseURL, guest.cookies)
    await page.goto(`/groups/${guest.groups.get('grp_japan_2024')}`)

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

  test('an expense opens with the keyboard to show its split', async ({
    page,
    context,
    baseURL,
  }) => {
    const guest = await seededGuest()
    await signInAs(context, baseURL, guest.cookies)
    await page.goto(`/groups/${guest.groups.get('grp_japan_2024')}`)

    const castle = page.locator('summary', { hasText: 'Osaka Castle entry' })
    await castle.focus()
    await page.keyboard.press('Enter')
    const details = page.locator('details', { has: castle })
    await expect(details).toHaveAttribute('open', '')
    await expect(details).toContainText('Not in this split: Taylor Kim')
  })

  test('$0 shares are shown, and other groups are a click away', async ({
    page,
    context,
    baseURL,
  }) => {
    const guest = await seededGuest()
    await signInAs(context, baseURL, guest.cookies)
    await page.goto(`/groups/${guest.groups.get('grp_japan_2024')}`)
    await page.setViewportSize({ width: 1440, height: 900 })

    await page
      .getByRole('navigation', { name: 'Groups' })
      .getByRole('link', { name: /Camping Weekend/ })
      .click()
    await expect(page).toHaveTitle('Camping Weekend · Expense Splitter')
    await expect(
      page
        .getByRole('navigation', { name: 'Groups' })
        .getByRole('link', { name: /Camping Weekend/ }),
    ).toHaveAttribute('aria-current', 'page')

    const gas = page.locator('details', { hasText: 'Gas for the drive' })
    await gas.locator('summary').click()
    await expect(gas).toContainText(/Jake Foster \(you\)\s*\$0\.00/)
  })

  test('the group list folds behind a button on mobile', async ({
    page,
    context,
    baseURL,
  }) => {
    const guest = await seededGuest()
    await signInAs(context, baseURL, guest.cookies)
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto(`/groups/${guest.groups.get('grp_japan_2024')}`)

    const toggle = page.getByRole('button', { name: /Groups: Trip to Japan/ })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('link', { name: /Apartment 4B/ })).toBeHidden()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('link', { name: /Apartment 4B/ })).toBeVisible()
  })

  test("another user's group is a 404", async ({ page, context, baseURL }) => {
    const owner = await seededGuest()
    const stranger = await seededGuest()
    await signInAs(context, baseURL, stranger.cookies)
    await page.goto(`/groups/${owner.groups.get('grp_japan_2024')}`)
    // The not-found page, streamed: the status is already 200 by the time
    // the Suspense boundary decides (as for #7's placeholder). noindex.
    await expect(
      page.getByText(/could not be found|404/i).first(),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Trip to Japan' }),
    ).toHaveCount(0)
  })
})
