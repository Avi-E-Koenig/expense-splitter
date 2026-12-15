import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// Same tags as a11y.spec.ts. Chromium only (playwright.config.ts).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [375, 1440]) {
    test(`charts have no axe violations (${scheme}, ${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto('/e2e-fixtures/charts')
      await expect(page.getByRole('figure')).toHaveCount(3)
      // With every table open and a tooltip showing, too.
      // Each opened table's button becomes "Hide table", so take the first left.
      const show = page.getByRole('button', { name: 'Show as table' })
      for (let n = 3; n > 0; n--) {
        await show.first().click()
        await expect(show).toHaveCount(n - 1)
      }
      await page
        .getByRole('group', { name: 'Spending per day' })
        .getByRole('img')
        .first()
        .focus()
      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations).toEqual([])
    })
  }
}

test('charts cause no layout shift', async ({ page }) => {
  await page.goto('/e2e-fixtures/charts')
  await expect(page.getByRole('figure')).toHaveCount(3)
  await page.waitForTimeout(500)
  const shift = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let total = 0
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            total += (entry as unknown as { value: number }).value
          }
        }).observe({ type: 'layout-shift', buffered: true })
        setTimeout(() => resolve(total), 200)
      }),
  )
  expect(shift).toBe(0)
})

// WCAG 1.4.10 reflow at 320 CSS px with 1.4.4's 200% text, as the
// dashboard's own check does, on the trip and on extreme data.
for (const extreme of [false, true]) {
  test(`reflows at 320px with 200% text${extreme ? ' (extreme data)' : ''}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/e2e-fixtures/charts')
    if (extreme) {
      await page.getByRole('button', { name: 'Extreme data' }).click()
    }
    await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
    const show = page.getByRole('button', { name: 'Show as table' })
    for (let n = 3; n > 0; n--) {
      await show.first().click()
      await expect(show).toHaveCount(n - 1)
    }
    const overflow = await page.evaluate(() => {
      const root = document.documentElement
      // A data table may scroll inside its own focusable region (WCAG
      // 1.4.10 exempts tables); the region itself must fit.
      const wide = [...document.querySelectorAll('body *')]
        .filter((el) => !el.closest('[role="region"] > table'))
        .filter((el) => el.getBoundingClientRect().right > root.clientWidth + 1)
        .map((el) => `${el.tagName} "${el.textContent?.slice(0, 20)}"`)
      const clipped = [...document.querySelectorAll('.tabular-nums')]
        .filter((el) => !el.closest('table'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent)
      return { scroll: root.scrollWidth - root.clientWidth, wide, clipped }
    })
    expect(overflow).toEqual({ scroll: 0, wide: [], clipped: [] })
  })
}
