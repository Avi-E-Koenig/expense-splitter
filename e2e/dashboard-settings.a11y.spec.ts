import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'

// #27: the settings page's accessibility, before and after a save (or,
// before the migration, in its "can't be saved yet" state). Chromium only
// (the config ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [375, 1280]) {
    test(`settings: no axe violations (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await signInAs(page.context(), baseURL, await seededGuest())
      await page.goto('/settings')
      await expect(page).toHaveTitle('Settings · Expense Splitter')
      await expectNoAxeViolations(page, 'settings: loaded')

      const save = page.getByRole('button', { name: 'Save settings' })
      if (await save.isEnabled()) {
        await page.getByRole('radio', { name: /^1 234,56/ }).check()
        await save.click()
        await expect(page.locator('form').getByRole('status')).toHaveText(
          'Settings saved.',
        )
        await expectNoAxeViolations(page, 'settings: saved')
      }
    })
  }
}
