import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #22 (docs/perf.md, "Group page"): the signed-in group page on CI's
// production build, as the shared owner on Trip to Japan. Read-only.
// Layout shift is measured over the whole page: the load, the streamed
// sections arriving, and a row expanded. LCP here is unthrottled, so it
// is a loose guard, not a field measure. Chromium only (the APIs are).

test.beforeEach(needsStack)

/** Loose: CI is unthrottled. perf.md records the measured values. */
const LCP_BUDGET_MS = 3_000
const CLS_BUDGET = 0.1

test('the group page: no layout shift over load, streaming and a row opened; LCP under 3 s', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'layout-shift and LCP entries are Chromium only',
  )
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number; __lcp: number }
    w.__cls = 0
    w.__lcp = 0
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & {
        value: number
        hadRecentInput: boolean
      })[]) {
        if (!e.hadRecentInput) w.__cls += e.value
      }
    }).observe({ type: 'layout-shift', buffered: true })
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__lcp = e.startTime
    }).observe({ type: 'largest-contentful-paint', buffered: true })
  })
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  // Every streamed section in.
  for (const name of [
    'Your balance',
    'Member balances',
    'Suggested settlements',
  ]) {
    await expect(page.getByRole('region', { name })).toBeVisible()
  }
  await expect(
    page.locator('summary', { hasText: 'Osaka Castle entry' }),
  ).toBeVisible()
  await page.waitForLoadState('networkidle')
  const castle = page.locator('summary', { hasText: 'Osaka Castle entry' })
  await castle.click()
  await expect(page.locator('details', { has: castle })).toHaveAttribute(
    'open',
    '',
  )
  // Let any late shift land before reading.
  await page.waitForTimeout(500)
  const { cls, lcp, ttfb } = await page.evaluate(() => {
    const w = window as unknown as { __cls: number; __lcp: number }
    const nav = performance.getEntriesByType(
      'navigation',
    )[0] as PerformanceNavigationTiming
    return { cls: w.__cls, lcp: w.__lcp, ttfb: nav.responseStart }
  })
  // Printed for docs/perf.md.
  console.log(
    `group page perf: CLS ${cls.toFixed(4)}, LCP ${Math.round(lcp)} ms, TTFB ${Math.round(ttfb)} ms`,
  )
  expect(cls, 'cumulative layout shift').toBeLessThanOrEqual(CLS_BUDGET)
  expect(lcp, 'largest contentful paint (ms)').toBeGreaterThan(0)
  expect(lcp, 'largest contentful paint (ms)').toBeLessThan(LCP_BUDGET_MS)
})
