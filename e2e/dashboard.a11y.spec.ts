import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { seededGuest, signInAs } from './support/guest'

// The dashboard at the three breakpoints in both themes, with an expense
// opened so its split is checked too. Chromium only (the config ignores
// *a11y.spec* in the other engines), like a11y.spec.ts.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const WIDTHS = [375, 768, 1440]

test.beforeEach(needsStack)

for (const scheme of ['light', 'dark'] as const) {
  for (const width of WIDTHS) {
    test(`dashboard has no axe violations (${scheme}, ${width}px)`, async ({
      page,
      context,
      baseURL,
    }) => {
      const guest = await seededGuest()
      await signInAs(context, baseURL, guest.cookies)
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto(`/groups/${guest.groups.get('grp_japan_2024')}`)
      await page.locator('summary', { hasText: 'Kyoto ryokan' }).click()
      if (width < 1024) {
        await page.getByRole('button', { name: /Groups:/ }).click()
      }
      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations).toEqual([])
    })
  }
}
