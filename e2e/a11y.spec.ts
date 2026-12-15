import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// WCAG 2.2 AA is the project's target (FM asks for 2.1 AA).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

const PAGES = ['/', '/privacy']
const WIDTHS = [375, 768, 1440]

for (const path of PAGES) {
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of WIDTHS) {
      test(`${path} has no axe violations (${scheme}, ${width}px)`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto(path)
        const { violations } = await new AxeBuilder({ page })
          .withTags(TAGS)
          .analyze()
        expect(violations).toEqual([])
      })
    }
  }
}
