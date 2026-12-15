import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// WCAG 2.2 AA is the project's target (FM asks for 2.1 AA).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

for (const scheme of ['light', 'dark'] as const) {
  test(`placeholder page has no axe violations (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('/')
    const { violations } = await new AxeBuilder({ page })
      .withTags(TAGS)
      .analyze()
    expect(violations).toEqual([])
  })
}
