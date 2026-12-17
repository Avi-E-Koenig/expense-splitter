import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

/** The WCAG tags every a11y spec checks. */
export const WCAG_TAGS = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22aa',
]

/**
 * axe on the page as it is now, in light and in dark (#22: a state the
 * a11y specs didn't reach). Leaves the page in the scheme it found.
 */
export async function expectNoAxeViolations(page: Page) {
  const before = await page.evaluate(() =>
    matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  )
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    const { violations } = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze()
    expect(violations, `axe, ${colorScheme}`).toEqual([])
  }
  await page.emulateMedia({ colorScheme: before })
}
