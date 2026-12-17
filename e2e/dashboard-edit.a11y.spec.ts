import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #11: the edit sheet and the delete dialog, open, with axe and the
// 320px / 200% text reflow check. Read-only (nothing is saved): the
// owner guest.

test.beforeEach(needsStack)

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
    [375, '100%'],
    [768, '100%'],
    [1280, '100%'],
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
      // The title streams in with the page's metadata: axe's
      // document-title check must not run before it.
      await expect(page).toHaveTitle(/Trip to Japan/)
      const activity = page.getByRole('region', { name: 'Activity' })
      await activity.getByText('JR Pass (7-day)', { exact: true }).click()
      if (text === '200%') {
        await page.addStyleTag({
          content: 'html { font-size: 200% !important }',
        })
      }
      await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
      await expect(
        page.getByRole('dialog', { name: 'Edit expense' }),
      ).toBeVisible()
      // Opening the sheet is a soft navigation (?edit=): its metadata
      // streams in again, so wait for the title before axe looks.
      await expect(page).toHaveTitle(/Trip to Japan/)
      await noOverflow(page)
      if (width === 320) {
        // Keyboard traversal with the sheet open: below lg it is modal
        // (#180), so Tab never leaves it for the page it covers (the
        // sticky Add included). That is what keeps a focused control from
        // being hidden behind it (WCAG 2.4.11).
        const sheet = page.getByRole('dialog', { name: 'Edit expense' })
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press('Tab')
          expect(
            await sheet.evaluate((el) => el.contains(document.activeElement)),
            `Tab ${i + 1}`,
          ).toBe(true)
        }
      }
      let { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations).toEqual([])
      await page
        .getByRole('button', { name: 'Close the edit expense form' })
        .click()
      await expect(
        page.getByRole('dialog', { name: 'Edit expense' }),
      ).toBeHidden()

      // The row is still expanded.
      await page.getByRole('button', { name: 'Delete JR Pass (7-day)' }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await noOverflow(page)
      ;({ violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze())
      expect(violations).toEqual([])
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()

      // A row in another currency (#165): the editor keeps its saved
      // rate, and its rate field opens. (Its summary, not its text: at
      // 320px/200% the long converted amount squeezes the description's
      // column to 0 width.)
      await activity
        .locator('summary', { hasText: 'Izakaya dinner in Dotonbori' })
        .click()
      await page
        .getByRole('button', { name: 'Edit Izakaya dinner in Dotonbori' })
        .click()
      const sheet = page.getByRole('dialog', { name: 'Edit expense' })
      await expect(sheet.getByText(/^Saved rate kept/)).toBeVisible()
      await expect(page).toHaveTitle(/Trip to Japan/)
      await noOverflow(page)
      ;({ violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze())
      expect(violations).toEqual([])
      await sheet.getByRole('button', { name: 'Edit rate' }).click()
      await expect(sheet.getByLabel(/^Exchange rate/)).toBeVisible()
      await expect(page).toHaveTitle(/Trip to Japan/)
      await noOverflow(page)
      ;({ violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze())
      expect(violations).toEqual([])
    })
  }
}
