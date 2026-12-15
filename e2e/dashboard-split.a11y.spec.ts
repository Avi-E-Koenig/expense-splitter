import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { hasSplitTypes } from './support/db'
import { dashboardGuests, signInAs } from './support/guest'

// #10: the split method controls' accessibility, on the shared owner's
// Trip to Japan. Read-only: the over-100% split never sends. Skipped until
// save_expense takes split types (the controls are hidden before then).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const SCHEMES = ['light', 'dark'] as const
const WIDTHS = [375, 768, 1280]

test.beforeEach(needsStack)
test.beforeEach(async () => {
  test.skip(!(await hasSplitTypes()), 'save_expense has no split types yet')
})

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of SCHEMES) {
  for (const width of WIDTHS) {
    test(`split methods: no axe violations, open and with an error (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme: scheme })
      const { owner } = dashboardGuests()
      await signInAs(page.context(), baseURL, owner)
      await page.goto(`/groups/${owner.groups.grp_japan_2024}?add=expense`)
      await expect(page).toHaveTitle('Trip to Japan · Expense Splitter')
      await page.getByLabel('Amount').fill('100')
      await page.getByLabel('Description').fill('Axe check')
      await page.getByText(/^Details:/).click()
      await page
        .getByRole('button', { name: 'Split equally', exact: true })
        .click()
      await page
        .getByRole('radiogroup', { name: 'Split method' })
        .getByRole('radio', { name: 'Percentages' })
        .check()
      await expectNoAxeViolations(page, 'percentages')

      await page
        .getByRole('textbox', { name: 'Alex Chen percentage', exact: true })
        .fill('50')
      await page.getByRole('button', { name: 'Save expense' }).click()
      await expect(
        page.getByText(/^Percentages must add up to 100%/),
      ).toBeVisible()
      await expectNoAxeViolations(page, 'error')
    })
  }
}
