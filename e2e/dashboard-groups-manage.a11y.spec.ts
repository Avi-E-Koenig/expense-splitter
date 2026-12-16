import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { GROUP_URL, seededGuest, signInAs } from './support/guest'

// #16: the new-group and settings pages' accessibility, each run as a
// fresh seeded guest (it creates a group). Chromium only (the config
// ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [375, 1280]) {
    test(`new group and settings: no axe violations (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await signInAs(page.context(), baseURL, await seededGuest())

      await page.goto('/groups/new')
      await expectNoAxeViolations(page, 'new: empty')
      await page.getByRole('button', { name: 'Create group' }).click()
      await expect(page.getByLabel('Group name')).toBeFocused()
      await expectNoAxeViolations(page, 'new: errors')

      await page.getByLabel('Group name').fill('Axe check')
      await page.getByLabel('Your name in this group').fill('Sam')
      await page.getByRole('button', { name: 'Create group' }).click()
      await expect(page).toHaveURL(GROUP_URL)
      // The client navigation streams the new page's title in.
      await expect(page).toHaveTitle('Axe check · Expense Splitter')
      await expectNoAxeViolations(page, 'group: welcome')

      await page.goto(`${page.url()}/settings`)
      await expectNoAxeViolations(page, 'settings')
      await page.getByRole('button', { name: 'Rename Sam' }).click()
      await page.getByLabel('New name for Sam').fill('')
      await page.getByRole('button', { name: 'Save name' }).click()
      await expect(page.getByLabel('New name for Sam')).toHaveAttribute(
        'aria-invalid',
        'true',
      )
      await expectNoAxeViolations(page, 'settings: rename error')
      await page.getByRole('button', { name: 'Cancel' }).click()

      await page.getByRole('button', { name: 'Delete group…' }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expectNoAxeViolations(page, 'settings: delete dialog')
      // Escape closes the native dialog.
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()
    })
  }
}

// WCAG 1.4.10 reflow at 320 CSS px with 1.4.4's 200% text.
test('settings reflow at 320px with 200% text', async ({ page, baseURL }) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`/groups/${guest.groups.grp_japan_2024}/settings`)
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await expect(
    page.getByRole('heading', { level: 1, name: 'Group settings' }),
  ).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
})
