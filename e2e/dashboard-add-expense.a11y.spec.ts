import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #8: the add-expense form's accessibility and layout, open on the shared
// owner's Trip to Japan. Read-only: nothing here saves (a failed check
// never sends). Chromium only (the config ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const SCHEMES = ['light', 'dark'] as const
const WIDTHS = [375, 768, 1280]

test.beforeEach(needsStack)

async function openForm(page: Page, baseURL: string | undefined) {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}?add=expense`)
  await expect(page.getByLabel('Amount')).toBeFocused()
}

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of SCHEMES) {
  for (const width of WIDTHS) {
    test(`add expense: no axe violations, open, with Details and errors (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme: scheme })
      await openForm(page, baseURL)
      await expectNoAxeViolations(page, 'open')

      await page.getByText(/split equally/).click()
      await expect(page.getByRole('group', { name: 'Paid by' })).toBeVisible()
      await expectNoAxeViolations(page, 'details')

      // An empty save: errors on the fields, focus on the first.
      await page.getByRole('button', { name: 'Save expense' }).click()
      await expect(page.getByLabel('Amount')).toBeFocused()
      await expect(page.getByText('Enter an amount.')).toBeVisible()
      await expectNoAxeViolations(page, 'errors')
    })
  }
}

// Below lg the sheet overlays the page's lower part: the page must still
// scroll its last content clear of it (real room, not just scroll
// padding), and keyboard focus behind it must scroll into view.
for (const width of [375, 768]) {
  test(`add expense: nothing stays hidden behind the sheet (${width}px)`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 700 })
    await openForm(page, baseURL)
    const sheetTop = async () =>
      (await page
        .getByRole('region', { name: 'Add an expense' })
        .boundingBox())!.y

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    const activity = page.getByRole('region', { name: 'Activity' })
    const bottom = await activity.evaluate(
      (el) => el.getBoundingClientRect().bottom,
    )
    expect(bottom).toBeLessThanOrEqual(await sheetTop())

    // The last link or button in the activity, reached by keyboard, is
    // scrolled above the sheet.
    const last = activity.locator('summary, a, button').last()
    await last.focus()
    const box = (await last.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(await sheetTop())
  })
}
