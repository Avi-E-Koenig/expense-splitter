import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'
import { expectNoOverflow } from './support/layout'

// #14: the Categories section of group settings: its states (empty,
// listed, a name error, the delete confirm) in both colour schemes, and
// reflow at 320px. Chromium only (the config ignores *a11y.spec*
// elsewhere). Each test is a fresh seeded guest (it adds a category).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`categories: no axe violations or overflow (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      const guest = await seededGuest()
      await signInAs(page.context(), baseURL, guest)
      await page.goto(`/groups/${guest.groups.grp_japan_2024}/settings`)
      const form = page.getByRole('form', { name: 'Add a category' })
      await expectNoAxeViolations(page, 'none added')

      await form.getByRole('button', { name: 'Add category' }).click()
      await expect(form.getByLabel('Name')).toHaveAttribute(
        'aria-invalid',
        'true',
      )
      await expectNoAxeViolations(page, 'name error')

      // A long, unbroken name must wrap, not widen the page.
      const name = `Equipment${'x'.repeat(31)}`
      await form.getByLabel('Name').fill(name)
      await form.getByRole('button', { name: 'Add category' }).click()
      await expect(
        page.getByRole('status').filter({ hasText: 'Added' }),
      ).toBeVisible()
      // The refresh has landed (the new row), and its title has streamed
      // back in (as after a client navigation in the #16 spec).
      await expect(
        page.getByRole('button', { name: `Delete ${name}` }),
      ).toBeVisible()
      await expect(page).toHaveTitle(/^Settings: /)
      await expectNoAxeViolations(page, 'one added')
      await expectNoOverflow(page, 'one added')

      await page.getByRole('button', { name: `Delete ${name}` }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expectNoAxeViolations(page, 'delete dialog')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()
    })
  }
}
