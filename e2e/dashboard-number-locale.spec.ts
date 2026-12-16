import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #27: amounts format with the page's locale, resolved on the server and
// shared with client components. With no saved number format (Automatic)
// it follows the request's Accept-Language, so a German browser sees
// German amounts everywhere on the page: the server-rendered parts and
// the add-expense sheet alike. (Static pages stay en-US: the build's
// route table shows none of them became dynamic.)

test.beforeEach(needsStack)
test.use({ locale: 'de-DE' })

test('Automatic: a German browser sees German amounts in the page and the sheet', async ({
  page,
  baseURL,
}) => {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const owner = dashboardGuests().owner
  await signInAs(page.context(), baseURL, owner)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()

  // Server-rendered: the balance card and the sidebar.
  // (Intl puts a no-break space before the symbol: \s matches it.)
  await expect(
    page.getByRole('region', { name: 'Your balance' }),
  ).toContainText(/\+216,46\s\$/)
  await expect(
    page
      .getByRole('navigation', { name: 'Groups' })
      .getByRole('link', { name: /Trip to Japan/ }),
  ).toContainText(/\+216,46\s\$/)

  // Client-rendered from the same locale: the split preview. Nothing is
  // saved: only the preview is read.
  await page.locator('#add-expense-button').click()
  await page.getByLabel('Amount', { exact: true }).fill('4000')
  const preview = page.getByRole('region', { name: 'Split preview' })
  await expect(preview).toContainText(/1\.000,00\s\$/)
  await expect(preview).not.toContainText('$1,000.00')

  expect(errors.filter((e) => /hydrat/i.test(e))).toEqual([])
})
