import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #147: closing one sheet and opening another before the close's
// navigation lands. Both URL changes then commit together, and the closed
// sheet's focus return used to pull focus out of the sheet just opened,
// so its Escape (which listens on the sheet) did nothing. Read-only: the
// owner guest. The navigations are held to make the overlap certain.

test.beforeEach(needsStack)

test('Escape closes the edit sheet opened while Add was still closing', async ({
  page,
  baseURL,
}) => {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Add expense' }).first().click()
  const adding = page.getByRole('region', { name: 'Add an expense' })
  await expect(adding.getByLabel('Amount', { exact: true })).toBeFocused()

  // Hold the router's RSC requests from Close until Edit has been clicked.
  let holding = true
  const held: (() => void)[] = []
  await page.route('**/groups/**', async (route) => {
    if (holding && route.request().headers()['rsc']) {
      await new Promise<void>((release) => held.push(release))
    }
    await route.fallback()
  })
  await adding
    .getByRole('button', { name: 'Close the add expense form' })
    .click()
  await page
    .getByRole('region', { name: 'Activity' })
    .getByText('JR Pass (7-day)', { exact: true })
    .click()
  await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
  await expect.poll(() => held.length).toBeGreaterThan(0)
  // Add's close is still held (not served from the router cache), so the
  // two navigations really overlap.
  await expect(adding).toBeVisible()
  holding = false
  for (const release of held.splice(0)) release()

  const editing = page.getByRole('region', { name: 'Edit expense' })
  await expect(adding).toBeHidden()
  await expect(editing.getByLabel('Amount', { exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editing).toBeHidden()
})
