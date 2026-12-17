import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, seededGuest, signInAs } from './support/guest'

// #22 (docs/perf.md, "Group page"): the signed-in group page on CI's
// production build, as the shared owner on Trip to Japan. Read-only.
// Layout shift is measured over the whole page: the load, the streamed
// sections arriving, and a row expanded; the first test's LCP is
// unthrottled, a loose guard. The second test throttles to Lighthouse's
// mobile profile for spec 130's "< 3 s". Chromium only (the APIs are).

test.beforeEach(needsStack)
// No retries: a retry measures a warmer page and can hide a regression
// (#95: 0.7432 on the first attempt, 0.0377 on the retry).
test.describe.configure({ retries: 0 })

/** Loose: CI is unthrottled. perf.md records the measured values. */
const LCP_BUDGET_MS = 3_000
const CLS_BUDGET = 0.1

/**
 * Runs in the page before its scripts: records CLS (largest session
 * window), the total shift, LCP and each shift's elements on window.
 */
function observeVitals() {
  const w = window as unknown as {
    __cls: number
    __total: number
    __lcp: number
    __lcpElement: string
    __lcpNode: Element | null
    __shifts: string[]
  }
  // CLS as Chrome defines it: the largest session window. A window
  // takes shifts less than 1 s apart, for at most 5 s; the total of
  // every shift is reported apart.
  w.__cls = 0
  w.__total = 0
  w.__lcp = 0
  w.__lcpElement = 'none'
  w.__lcpNode = null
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
      if (e.startTime - windowLast < 1000 && e.startTime - windowStart < 5000) {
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
    for (const e of list.getEntries() as (PerformanceEntry & {
      element: Element | null
    })[]) {
      w.__lcp = e.startTime
      // The entry's element as it was when it painted, and the node, to
      // tell later whether it is still in the page.
      w.__lcpElement = describe(e.element)
      w.__lcpNode = e.element
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true })
}

test('the group page: no layout shift over load, streaming and a row opened; LCP under 3 s', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'layout-shift and LCP entries are Chromium only',
  )
  await page.addInitScript(observeVitals)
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

// Lighthouse's mobile profile as DevTools (request-level) throttling
// applies it: Slow 4G's 150 ms RTT and 1.6 Mbps become 562.5 ms latency,
// 1474.56 kbps down and 675 kbps up, with the CPU slowed 4x. A CI runner,
// not a phone: indicative, but no longer unthrottled. Spec 130: < 3 s.
const MOBILE = {
  latency: 562.5,
  downloadThroughput: (1474.56 * 1024) / 8,
  uploadThroughput: (675 * 1024) / 8,
  cpuSlowdown: 4,
}

test('the group page on a throttled mobile profile: LCP and the dashboard under 3 s', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP throttling is Chromium only')
  // A throttled load is slow by design.
  test.setTimeout(120_000)
  await page.addInitScript(observeVitals)
  // LCP is whichever element paints largest, so also time the dashboard
  // itself: the Member balances heading rendered
  // and visible (not just inserted, which streaming does inside a hidden
  // Suspense boundary). Checked every frame; recorded after that frame's
  // paint (a task queued from rAF runs once the frame is presented).
  await page.addInitScript(() => {
    const w = window as unknown as { __content: number }
    w.__content = 0
    const check = () => {
      const h = document.getElementById('member-balances')
      const box = h?.getBoundingClientRect()
      if (h && box && box.width > 0 && box.height > 0 && h.checkVisibility()) {
        setTimeout(() => (w.__content = performance.now()), 0)
        return
      }
      requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  })
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.setViewportSize({ width: 375, height: 800 })

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: MOBILE.latency,
    downloadThroughput: MOBILE.downloadThroughput,
    uploadThroughput: MOBILE.uploadThroughput,
  })
  await cdp.send('Emulation.setCPUThrottlingRate', {
    rate: MOBILE.cpuSlowdown,
  })

  await page.goto(`/groups/${owner.groups.grp_japan_2024}`, {
    timeout: 60_000,
  })
  for (const name of [
    'Your balance',
    'Member balances',
    'Suggested settlements',
  ]) {
    await expect(page.getByRole('region', { name })).toBeVisible({
      timeout: 30_000,
    })
  }
  await page.waitForLoadState('networkidle', { timeout: 60_000 })
  const { lcp, fcp, ttfb, cls, lcpElement, content, shifts } =
    await page.evaluate(() => {
      const w = window as unknown as {
        __shifts: string[]
        __cls: number
        __lcp: number
        __lcpElement: string
        __lcpNode: Element | null
        __content: number
      }
      const nav = performance.getEntriesByType(
        'navigation',
      )[0] as PerformanceNavigationTiming
      const paint = performance.getEntriesByName('first-contentful-paint')[0]
      return {
        lcp: w.__lcp,
        fcp: paint?.startTime ?? 0,
        ttfb: nav.responseStart,
        cls: w.__cls,
        content: w.__content,
        lcpElement: `${w.__lcpElement}${w.__lcpNode && !w.__lcpNode.isConnected ? ' (since removed)' : ''}`,
        shifts: w.__shifts,
      }
    })
  await cdp.detach()
  // Printed for docs/perf.md.
  console.log(
    `group page throttled: LCP ${Math.round(lcp)} ms (${lcpElement}), dashboard ${Math.round(content)} ms, FCP ${Math.round(fcp)} ms, TTFB ${Math.round(ttfb)} ms, CLS ${cls.toFixed(4)}`,
  )
  console.log(`group page throttled shifts:\n${shifts.join('\n')}`)
  expect(lcp, 'largest contentful paint (ms)').toBeGreaterThan(0)
  expect(lcp, 'largest contentful paint (ms), throttled').toBeLessThan(3_000)
  expect(content, 'dashboard shown (ms), throttled').toBeGreaterThan(0)
  expect(content, 'dashboard shown (ms), throttled').toBeLessThan(3_000)
  // #168: the web font lands about when the dashboard paints, so the
  // fallback must take Manrope's room even without Arial (CI's Linux).
  expect(cls, 'CLS (largest session window), throttled').toBeLessThan(
    CLS_BUDGET,
  )
})

test('adding an expense: shown under 1 s after Save, on a 4× slower CPU', async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP throttling is Chromium only')
  // FM's "expense entry to confirmation < 1 s (optimistic updates)". The
  // clock starts at the Save click. "Shown" is the first time the new
  // description is in the pending list or the activity list (the "Saving…"
  // row); "saved" is the server's "Saved …" notice. The CPU runs 4× slower,
  // as on Lighthouse's mobile profile; the network isn't throttled, since
  // the optimistic row doesn't wait for it. A fresh guest per attempt, so
  // a retry starts from the sample balance too.
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(`/groups/${guest.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
  await page.locator('#add-expense-button-mobile').click()
  await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
  const description = `Timed ${randomUUID().slice(0, 8)}`
  await page.getByLabel('Amount', { exact: true }).fill('40')
  await page.getByLabel('Description').fill(description)

  await page.evaluate((text) => {
    const w = window as unknown as {
      __t: { click: number; shown: number; saved: number; balance: number }
    }
    w.__t = { click: 0, shown: 0, saved: 0, balance: 0 }
    const check = () => {
      if (!w.__t.click) return
      const now = performance.now()
      // The pending list or the activity list, never the form itself.
      const lists = document.querySelectorAll(
        'ul[aria-label="Expenses being saved"], section[aria-labelledby="activity"]',
      )
      if (!w.__t.shown && [...lists].some((l) => l.textContent?.includes(text)))
        w.__t.shown = now
      if (!w.__t.saved && document.body.textContent?.includes(`Saved ${text}`))
        w.__t.saved = now
      // $40.00 split four ways, you paid: your balance +$216.46 → +$246.46.
      const card = document.querySelector(
        'section[aria-labelledby="your-balance"]',
      )
      if (!w.__t.balance && card?.textContent?.includes('+$246.46'))
        w.__t.balance = now
    }
    new MutationObserver(check).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    })
    document.addEventListener(
      'click',
      (e) => {
        const button = (e.target as Element).closest('button')
        if (button?.textContent?.trim() === 'Save expense')
          w.__t.click = performance.now()
      },
      { capture: true },
    )
  }, description)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.locator('p:not(.sr-only)').getByText(`Saved ${description}, $40.00.`),
  ).toBeVisible({ timeout: 15_000 })
  // The balance follows the server's refresh, after the notice: wait for
  // all three marks while the CPU is still throttled.
  await page.waitForFunction(
    () => {
      const t = (window as unknown as { __t: Record<string, number> }).__t
      return t.shown > 0 && t.saved > 0 && t.balance > 0
    },
    undefined,
    { timeout: 15_000 },
  )
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await cdp.detach()
  const t = await page.evaluate(
    () =>
      (window as unknown as { __t: Record<string, number> }).__t as {
        click: number
        shown: number
        saved: number
        balance: number
      },
  )
  const shown = t.shown - t.click
  const saved = t.saved - t.click
  const balance = t.balance - t.click
  // Printed for docs/perf.md.
  console.log(
    `add expense, 4× CPU: shown ${Math.round(shown)} ms, balance ${Math.round(balance)} ms, saved ${Math.round(saved)} ms after Save`,
  )
  expect(t.click, 'Save click recorded').toBeGreaterThan(0)
  expect(shown, 'shown after Save (ms)').toBeGreaterThanOrEqual(0)
  expect(shown, 'shown after Save (ms)').toBeLessThan(1_000)
  // FM's "balance recalculation < 500 ms": the balance waits for the
  // server's refresh, which a busy runner can slow (347 ms on CI), so the
  // guard is looser than the target; docs/perf.md records the values.
  expect(balance, 'balance after Save (ms)').toBeGreaterThanOrEqual(0)
  expect(balance, 'balance after Save (ms)').toBeLessThan(1_000)
  expect(saved, 'saved after Save (ms)').toBeGreaterThanOrEqual(shown)
})
