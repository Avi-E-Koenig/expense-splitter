import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #22 (docs/perf.md, "Group page"): the signed-in group page on CI's
// production build, as the shared owner on Trip to Japan. Read-only.
// Layout shift is measured over the whole page: the load, the streamed
// sections arriving, and a row expanded. LCP here is unthrottled, so it
// is a loose guard, not a field measure. Chromium only (the APIs are).

test.beforeEach(needsStack)
// No retries: a retry measures a warmer page and can hide a regression
// (#95: 0.7432 on the first attempt, 0.0377 on the retry).
test.describe.configure({ retries: 0 })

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
    const w = window as unknown as {
      __cls: number
      __total: number
      __lcp: number
      __shifts: string[]
    }
    // CLS as Chrome defines it: the largest session window. A window
    // takes shifts less than 1 s apart, for at most 5 s; the total of
    // every shift is reported apart.
    w.__cls = 0
    w.__total = 0
    w.__lcp = 0
    w.__shifts = []
    let windowValue = 0
    let windowStart = -Infinity
    let windowLast = -Infinity
    const describe = (n: Node | null) => {
      if (!(n instanceof Element)) return String(n?.nodeName)
      const label =
        n.getAttribute('aria-labelledby') ??
        n.id ??
        n.getAttribute('aria-label') ??
        ''
      return `${n.tagName}${label ? '#' + label : ''}.${(n.getAttribute('class') ?? '').slice(0, 50)} "${(n.textContent ?? '').slice(0, 30)}"`
    }
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & {
        value: number
        hadRecentInput: boolean
        sources: { node: Node | null }[]
      })[]) {
        if (e.hadRecentInput) continue
        w.__total += e.value
        if (
          e.startTime - windowLast < 1000 &&
          e.startTime - windowStart < 5000
        ) {
          windowValue += e.value
        } else {
          windowValue = e.value
          windowStart = e.startTime
        }
        windowLast = e.startTime
        w.__cls = Math.max(w.__cls, windowValue)
        // Which elements moved: for docs/perf.md and diagnosis.
        w.__shifts.push(
          `${e.value.toFixed(4)} at ${Math.round(e.startTime)} ms: ${e.sources.map((s) => describe(s.node)).join(' | ')}`,
        )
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
  const loadCls = await page.evaluate(
    () => (window as unknown as { __cls: number }).__cls,
  )
  const castle = page.locator('summary', { hasText: 'Osaka Castle entry' })
  await castle.click()
  await expect(page.locator('details', { has: castle })).toHaveAttribute(
    'open',
    '',
  )
  // Let any late shift land before reading.
  await page.waitForTimeout(500)
  const { cls, total, lcp, ttfb, shifts } = await page.evaluate(() => {
    const w = window as unknown as {
      __cls: number
      __total: number
      __lcp: number
      __shifts: string[]
    }
    const nav = performance.getEntriesByType(
      'navigation',
    )[0] as PerformanceNavigationTiming
    return {
      cls: w.__cls,
      total: w.__total,
      lcp: w.__lcp,
      ttfb: nav.responseStart,
      shifts: w.__shifts,
    }
  })
  // Printed for docs/perf.md.
  console.log(
    `group page perf: CLS ${cls.toFixed(4)} (largest session window; ${loadCls.toFixed(4)} before the row opened), total shift ${total.toFixed(4)}, LCP ${Math.round(lcp)} ms, TTFB ${Math.round(ttfb)} ms`,
  )
  console.log(`group page shifts:\n${shifts.join('\n')}`)
  expect(cls, 'cumulative layout shift').toBeLessThanOrEqual(CLS_BUDGET)
  expect(lcp, 'largest contentful paint (ms)').toBeGreaterThan(0)
  expect(lcp, 'largest contentful paint (ms)').toBeLessThan(LCP_BUDGET_MS)
})
