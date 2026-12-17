import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'
import { expectNoOverflow } from './support/layout'

// #129: at 320px with 200% text, a row's amounts squeezed its description
// to 0px wide, and avatar initials could wrap. The row now wraps its
// amounts onto their own line. Read-only, on the shared owner's Trip to
// Japan (JPY rows with long converted amounts), light and dark.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

for (const scheme of ['light', 'dark'] as const) {
  test(`activity rows at 320px with 200% text keep their descriptions readable (${scheme})`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.emulateMedia({ colorScheme: scheme })
    const { owner } = dashboardGuests()
    await signInAs(page.context(), baseURL, owner)
    await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
    ).toBeVisible()
    await expect(page).toHaveTitle('Trip to Japan · Expense Splitter')
    await page.addStyleTag({ content: 'html { font-size: 200% !important }' })

    const list = page.getByRole('region', { name: 'Activity' })
    await expect(list.getByRole('listitem').first()).toBeVisible()
    const layout = await list.evaluate((root) => {
      const rem = parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      )
      const rows = [...root.querySelectorAll('li')]
      // Each row's first text block: the description, or "A paid B".
      const narrow = rows
        .map((li) => li.querySelector('.flex-1 > span'))
        .filter((el) => el && el.getBoundingClientRect().width < 3 * rem - 1)
        .map((el) => el!.textContent)
      // Initials on one line: as tall as the avatar circle is wide.
      const wrapped = [...root.querySelectorAll('.rounded-full[aria-hidden]')]
        .filter((el) => el.scrollHeight > el.clientWidth + 1)
        .map((el) => el.textContent)
      return { rows: rows.length, narrow, wrapped }
    })
    expect(layout.rows).toBeGreaterThan(0)
    expect(layout).toMatchObject({ narrow: [], wrapped: [] })
    await expectNoOverflow(page, `rows, ${scheme}`)
    const { violations } = await new AxeBuilder({ page })
      .withTags(TAGS)
      .analyze()
    expect(violations).toEqual([])
  })
}
