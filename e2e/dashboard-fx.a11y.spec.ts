import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'
import { expectNoOverflow } from './support/layout'

// #12's new entry states (docs/fx.md §8: axe and 320px/200%), on the
// shared owner's Trip to Japan, in light and dark: a fresh preview, a
// manual rate far from market, an outdated rate, a missing rate with its
// error, and settle up in another currency. Read-only: nothing is saved
// (the missing rate never sends). Chromium only (the config ignores
// *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function expectClean(page: Page, state: string) {
  await expectNoOverflow(page, state)
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  test(`currency and rate states at 320px with 200% text: no sideways scroll, no axe violations (${scheme})`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.emulateMedia({ colorScheme: scheme })
    const { owner } = dashboardGuests()
    await signInAs(page.context(), baseURL, owner)
    await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
    ).toBeVisible()
    await page.addStyleTag({ content: 'html { font-size: 200% !important }' })

    const sheet = page.getByRole('dialog', { name: 'Add an expense' })
    const currency = page.getByRole('combobox', { name: /^Currency:/ })
    const rate = page.getByLabel(/^Exchange rate/)
    await page.locator('#add-expense-button-mobile').click()
    await page.getByLabel('Amount', { exact: true }).fill('2400')
    await currency.selectOption('JPY')
    await expect(sheet.getByText('≈ $15.00')).toBeVisible()
    await expect(page).toHaveTitle('Trip to Japan · Expense Splitter')
    await expectClean(page, 'JPY, fresh preview')

    await page.getByRole('button', { name: 'Edit rate' }).click()
    await rate.fill('1')
    await expect(sheet.getByText(/far from the market rate/)).toBeVisible()
    await expectClean(page, 'JPY, manual rate far from market')

    await currency.selectOption('GBP')
    await expect(sheet.getByText(/^Outdated: market rate/)).toBeVisible()
    await expectClean(page, 'GBP, outdated')

    await currency.selectOption('CHF')
    await page.getByRole('button', { name: 'Save expense' }).click()
    await expect(rate).toBeFocused()
    await expectClean(page, 'CHF, missing rate with its error')
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()

    await page
      .getByRole('region', { name: 'Member balances' })
      .getByRole('button', { name: / paid you$/ })
      .first()
      .click()
    await currency.selectOption('EUR')
    await page.getByLabel('Amount', { exact: true }).fill('10')
    await expect(
      page
        .getByRole('dialog', { name: 'Record a payment' })
        .getByText('≈ $12.50'),
    ).toBeVisible()
    await expectClean(page, 'settle in EUR')
  })
}
