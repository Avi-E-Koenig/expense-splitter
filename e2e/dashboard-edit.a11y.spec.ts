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
        page.getByRole('region', { name: 'Edit expense' }),
      ).toBeVisible()
      // Opening the sheet is a soft navigation (?edit=): its metadata
      // streams in again, so wait for the title before axe looks.
      await expect(page).toHaveTitle(/Trip to Japan/)
      await noOverflow(page)
      if (width === 320) {
        // Keyboard traversal with the sheet open: Tab never reaches the
        // covered sticky Add, and whatever it reaches behind the sheet is
        // scrolled up into the strip above it (the page reserves the
        // sheet's height). WCAG 2.4.11 (AA): never ENTIRELY hidden. At
        // 320px with 200% text that strip is ~72px, shorter than an 88px
        // button, so a tall control may be partly covered, but some of it
        // must show in the strip between the viewport top and the sheet.
        const sticky = page.locator('#add-expense-button-mobile')
        let behind = 0
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press('Tab')
          await expect(sticky).not.toBeFocused()
          const focus = await page.evaluate(() => {
            const sheet = document.querySelector('[data-sheet="edit"]')
            const el = document.activeElement as HTMLElement | null
            if (!sheet || !el || sheet.contains(el) || el === document.body) {
              return null
            }
            const r = el.getBoundingClientRect()
            const strip = Math.min(
              sheet.getBoundingClientRect().top,
              window.innerHeight,
            )
            const shown = Math.min(r.bottom, strip) - Math.max(r.top, 0)
            return { html: el.outerHTML.slice(0, 80), shown }
          })
          if (focus === null) continue
          behind++
          expect(focus.shown, focus.html).toBeGreaterThan(0)
        }
        // The walk really left the sheet: the check above ran.
        expect(behind).toBeGreaterThan(0)
      }
      let { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations).toEqual([])
      // (Escape closes it only from inside: the Tab walk may have left.)
      await page
        .getByRole('button', { name: 'Close the edit expense form' })
        .click()
      await expect(
        page.getByRole('region', { name: 'Edit expense' }),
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
      const sheet = page.getByRole('region', { name: 'Edit expense' })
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
