import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'

// #14: a custom category works like a predefined one in the filters and
// the breakdown. Add one in settings, file an expense under it, then
// filter by it (form, URL, reload, a case-folded URL) and read the
// Category totals. Its name holds "&" and a space, so the URL encodes it.
// A fresh seeded guest (this writes); Chromium only: one engine writes.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})
test.use({ viewport: { width: 1280, height: 900 } })

const activityRows = (page: Page) =>
  page.getByRole('region', { name: 'Activity' }).getByRole('listitem')
const breakdown = (page: Page) =>
  page.getByRole('list', { name: /Category totals/ })
/** The page URL is exactly this path and query (escaped for a RegExp). */
const exactly = (pathAndQuery: string) =>
  new RegExp(`${pathAndQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
const results = (page: Page) =>
  page.getByRole('status', { name: 'Filter results' })

test('a custom category filters and breaks down like a built-in one', async ({
  page,
  baseURL,
}) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  const path = `/groups/${guest.groups.grp_japan_2024}`
  const tag = randomUUID().slice(0, 6)
  const name = `Ski & Snow ${tag}`
  const description = `Lift pass ${tag}`

  // Add it in settings.
  await page.goto(`${path}/settings`)
  const add = page.getByRole('form', { name: 'Add a category' })
  await add.getByLabel('Name').fill(name)
  await add.getByRole('button', { name: 'Add category' }).click()
  await expect(
    page.getByRole('region', { name: 'Categories' }).getByRole('status'),
  ).toHaveText(`Added “${name}”.`)

  // File one expense under it.
  await page.goto(`${path}?add=expense`)
  const sheet = page.getByRole('region', { name: 'Add an expense' })
  await sheet.getByLabel('Amount', { exact: true }).fill('120')
  await sheet.getByLabel('Description').fill(description)
  await sheet.getByText(/^Details:/).click()
  await sheet.getByLabel('Category').selectOption({ label: name })
  await sheet.getByRole('button', { name: 'Save expense' }).click()
  await expect(sheet).toBeHidden()
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByText(description),
  ).toHaveCount(1)

  // Unfiltered, the breakdown already lists it beside the built-in ones.
  const row = breakdown(page).getByRole('listitem').filter({ hasText: name })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('$120.00')
  expect(await breakdown(page).getByRole('listitem').count()).toBeGreaterThan(1)

  // Filter by it through the form: the URL carries the exact name.
  await page.getByText('Filter expenses').click()
  const filters = page.getByRole('form', { name: 'Filter expenses' })
  await filters.getByLabel('Category').selectOption(name)
  await filters.getByRole('button', { name: 'Apply filters' }).click()
  const query = new URLSearchParams({ category: name }).toString()
  await expect(page).toHaveURL(exactly(`${path}?${query}`))
  await expect(activityRows(page)).toHaveCount(1)
  await expect(activityRows(page)).toContainText(description)
  await expect(results(page)).toContainText(`1 expense, $120.00 · ${name}`)
  await expect(breakdown(page).getByRole('listitem')).toHaveCount(1)
  await expect(breakdown(page)).toContainText(name)
  await expect(breakdown(page)).toContainText('100%')

  // The URL is the state: a reload shows the same.
  await page.reload()
  await expect(activityRows(page)).toHaveCount(1)
  await expect(
    page.getByRole('form', { name: 'Filter expenses' }).getByLabel('Category'),
  ).toHaveValue(name)

  // A case-folded name finds the one custom category and redirects to its
  // exact name, as for a built-in one.
  const folded = new URLSearchParams({
    category: name.toLowerCase(),
  }).toString()
  await page.goto(`${path}?${folded}`)
  await expect(page).toHaveURL(exactly(`${path}?${query}`))
  await expect(activityRows(page)).toHaveCount(1)
})
