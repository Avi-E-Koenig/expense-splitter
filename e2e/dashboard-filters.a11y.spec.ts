import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #14: the filtered dashboard, filters open, with an inverted range (its
// error state) and with a match, at desktop width and at 320px / 200%.

test.beforeEach(needsStack)

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const QUERIES = {
  match: '?category=Food+%26+Drink&from=2024-03-01&to=2024-03-31',
  'inverted range': '?from=2024-03-25&to=2024-03-20',
  'no match': '?category=Utilities',
}

for (const scheme of ['light', 'dark'] as const) {
  for (const [state, query] of Object.entries(QUERIES)) {
    for (const [width, text] of [
      [1440, '100%'],
      [320, '200%'],
    ] as const) {
      test(`filters, ${state}: axe and reflow (${scheme}, ${width}px, ${text} text)`, async ({
        page,
        baseURL,
      }) => {
        const { owner } = dashboardGuests()
        await signInAs(page.context(), baseURL, owner)
        await page.setViewportSize({ width, height: 800 })
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto(`/groups/${owner.groups.grp_japan_2024}${query}`)
        await expect(
          page.getByRole('form', { name: 'Filter expenses' }),
        ).toBeVisible()
        if (text === '200%') {
          await page.addStyleTag({
            content: 'html { font-size: 200% !important }',
          })
        }
        // Nothing wider than the viewport, even inside a box that hides
        // overflow (dashboard.a11y.spec.ts's check).
        const wide = await page.evaluate(() => {
          const width = document.documentElement.clientWidth
          return [...document.querySelectorAll('body *')]
            .filter((el) => el.getBoundingClientRect().right > width + 1)
            .map((el) => `${el.tagName} "${el.textContent?.slice(0, 20)}"`)
        })
        expect(wide).toEqual([])
        const { violations } = await new AxeBuilder({ page })
          .withTags(TAGS)
          .analyze()
        expect(violations).toEqual([])
      })
    }
  }
}
