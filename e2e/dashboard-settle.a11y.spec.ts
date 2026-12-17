import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #9: the settle form's accessibility, open on the shared owner's Trip to
// Japan. Read-only: nothing here records (an over-the-cap amount never
// sends). Chromium only (the config ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const SCHEMES = ['light', 'dark'] as const
const WIDTHS = [375, 768, 1280]

test.beforeEach(needsStack)

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of SCHEMES) {
  for (const width of WIDTHS) {
    test(`settle: no axe violations, closed, open and with an error (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme: scheme })
      const { owner } = dashboardGuests()
      await signInAs(page.context(), baseURL, owner)
      await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
      const balances = page.getByRole('region', { name: 'Member balances' })
      await expect(
        balances.getByRole('button', { name: 'Record a payment' }),
      ).toBeVisible()
      await expectNoAxeViolations(page, 'closed')

      const shortcut = balances
        .getByRole('button', { name: / paid you$/ })
        .first()
      await shortcut.click()
      await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
      // The client navigation (?add=settlement) streams the title back in.
      await expect(page).toHaveTitle('Trip to Japan · Expense Splitter')
      await expectNoAxeViolations(page, 'open')

      await page.getByLabel('Amount', { exact: true }).fill('999999')
      await page
        .getByRole('button', { name: 'Record payment', exact: true })
        .click()
      await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
      await expect(page.getByText(/^At most \$/)).toBeVisible()
      await expectNoAxeViolations(page, 'error')

      // Escape closes it and focus returns to the shortcut.
      await page.keyboard.press('Escape')
      await expect(
        page.getByRole('dialog', { name: 'Record a payment' }),
      ).toBeHidden()
      await expect(shortcut).toBeFocused()
    })
  }
}
