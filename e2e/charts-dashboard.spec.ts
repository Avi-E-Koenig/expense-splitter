import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #15 close-out: the charts on the real dashboard, not the fixture page
// (charts.spec.ts): they follow a member + role filter from the URL, and
// nothing in them shifts the layout after load. Read-only, shared owner.

test.beforeEach(needsStack)

async function open(page: Page, baseURL: string | undefined) {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  const charts = page.getByRole('region', { name: 'Spending' })
  await expect(charts.getByRole('figure')).toHaveCount(3)
  return charts
}

test('a member + role filter narrows the charts with the list', async ({
  page,
  baseURL,
}) => {
  const charts = await open(page, baseURL)
  const overTime = charts.getByRole('figure', { name: 'Spending over time' })
  await expect(overTime).toContainText('across 13 expenses')

  await page.getByText('Filter expenses').click()
  const form = page.getByRole('form', { name: 'Filter expenses' })
  await form
    .getByLabel('Member', { exact: true })
    .selectOption({ label: 'Taylor Kim' })
  await form.getByLabel('Member’s part').selectOption('Shared')
  await form.getByRole('button', { name: 'Apply filters' }).click()
  // Taylor shares every expense but the Osaka Castle entry: the charts
  // count the same 12 as the activity list.
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByRole('listitem'),
  ).toHaveCount(12)
  await expect(overTime).toContainText('across 12 expenses')
})

for (const width of [375, 1280]) {
  test(`the charts cause no layout shift on the group page (${width}px)`, async ({
    page,
    baseURL,
    browserName,
  }) => {
    // layout-shift entries are Chromium-only; elsewhere this would pass
    // without measuring anything.
    test.skip(browserName !== 'chromium', 'layout-shift is Chromium-only')
    await page.setViewportSize({ width, height: 900 })
    const charts = await open(page, baseURL)
    await charts.scrollIntoViewIfNeeded()
    await page.waitForTimeout(500)
    // Only shifts of nodes inside the charts' section count: the page's
    // other parts have their own checks.
    const shift = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const section = document.getElementById('charts')?.closest('section')
          let total = 0
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              const e = entry as unknown as {
                value: number
                sources?: { node?: Node | null }[]
              }
              if (e.sources?.some((s) => s.node && section?.contains(s.node))) {
                total += e.value
              }
            }
          }).observe({ type: 'layout-shift', buffered: true })
          setTimeout(() => resolve(total), 300)
        }),
    )
    expect(shift).toBe(0)
  })
}
