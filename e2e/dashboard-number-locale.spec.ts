import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #27: amounts format with the page's locale (en-US until settings land),
// never the browser's own. Before, the add-expense sheet formatted with
// the runtime default, so a German browser saw "1.000,00 $" there while
// the server-rendered page said "$1,000.00".

test.beforeEach(needsStack)
test.use({ locale: 'de-DE' })

test('a German browser sees en-US amounts in the server page and the sheet', async ({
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

  // Control: the browser's own default really is German, so the checks
  // below would fail if a formatter fell back to it.
  // (Intl puts a no-break space before the symbol: compare as plain spaces.)
  expect(
    await page.evaluate(() =>
      new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: 'USD',
      })
        .format(1000)
        .replace(/\s/g, ' '),
    ),
  ).toBe('1.000,00 $')

  await expect(
    page.getByRole('region', { name: 'Your balance' }),
  ).toContainText('+$216.46')

  await page.locator('#add-expense-button').click()
  await page.getByLabel('Amount').fill('4000')
  // $4,000.00 between the group's 4 members: $1,000.00 each. Nothing is
  // saved: only the preview is read.
  const preview = page.getByRole('region', { name: 'Split preview' })
  await expect(preview).toContainText('$1,000.00')
  await expect(preview).not.toContainText('1.000,00')

  expect(errors.filter((e) => /hydrat/i.test(e))).toEqual([])
})
