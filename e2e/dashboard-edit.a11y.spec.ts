import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { hasEditRpcs } from './support/edits'
import { dashboardGuests, signInAs } from './support/guest'

// #11: the edit sheet and the delete dialog, open, with axe and the
// 320px / 200% text reflow check. Read-only (nothing is saved): the
// owner guest. Skipped until the stack has the #11 RPCs.

test.beforeEach(needsStack)
test.beforeEach(async () => {
  test.skip(!(await hasEditRpcs()), 'the #11 RPCs are not migrated yet')
})

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

async function noOverflow(page: Page) {
  const wide = await page.evaluate(() => {
    const width = document.documentElement.clientWidth
    return [...document.querySelectorAll('body *')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.right > width + 1
      })
      .map((el) => `${el.tagName} "${el.textContent?.slice(0, 20)}"`)
  })
  expect(wide).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  for (const [width, text] of [
    [1440, '100%'],
    [320, '200%'],
  ] as const) {
    test(`edit sheet and delete dialog (${scheme}, ${width}px, ${text} text)`, async ({
      page,
      baseURL,
    }) => {
      const { owner } = dashboardGuests()
      await signInAs(page.context(), baseURL, owner)
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
      const activity = page.getByRole('region', { name: 'Activity' })
      await activity.getByText('JR Pass (7-day)', { exact: true }).click()
      if (text === '200%') {
        await page.addStyleTag({
          content: 'html { font-size: 200% !important }',
        })
      }
      await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
      await expect(
        page.getByRole('region', { name: 'Edit expense' }),
      ).toBeVisible()
      await noOverflow(page)
      if (width === 320) {
        // The sheet covers the sticky Add: Tab never reaches it.
        const sticky = page.locator('#add-expense-button-mobile')
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press('Tab')
          await expect(sticky).not.toBeFocused()
        }
      }
      let { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations).toEqual([])
      await page.keyboard.press('Escape')

      await activity.getByText('JR Pass (7-day)', { exact: true }).click()
      await page.getByRole('button', { name: 'Delete JR Pass (7-day)' }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await noOverflow(page)
      ;({ violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze())
      expect(violations).toEqual([])
    })
  }
}
