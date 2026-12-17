import { expect, test, type Page } from '@playwright/test'
import { sql } from './support/account'
import { needsDb, needsStack } from './support/auth'
import { dashboardGuests, seededGuest, signInAs } from './support/guest'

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

// The observer starts before any page script (addInitScript) and the
// viewport is tall enough that the charts are on screen from first paint,
// so hydration shifts are caught; a control shift proves the measurement
// would report one.
const VIEWPORT_HEIGHT = 6000

/** Total layout shift so far whose sources are inside the charts' section. */
const chartShift = (page: Page) =>
  page.evaluate(() => {
    const section = document.getElementById('charts')?.closest('section')
    const shifts = (
      window as unknown as {
        __shifts: { value: number; sources?: { node?: Node | null }[] }[]
      }
    ).__shifts
    return shifts
      .filter((e) =>
        e.sources?.some((s) => s.node && section?.contains(s.node)),
      )
      .reduce((sum, e) => sum + e.value, 0)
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
    await page.addInitScript(() => {
      const w = window as unknown as { __shifts: PerformanceEntry[] }
      w.__shifts = []
      new PerformanceObserver((list) => {
        w.__shifts.push(...list.getEntries())
      }).observe({ type: 'layout-shift', buffered: true })
    })
    await page.setViewportSize({ width, height: VIEWPORT_HEIGHT })
    const charts = await open(page, baseURL)

    // The measurement is real: the entry type exists, the section exists
    // and was on screen without scrolling.
    expect(
      await page.evaluate(() =>
        PerformanceObserver.supportedEntryTypes.includes('layout-shift'),
      ),
    ).toBe(true)
    const box = await charts.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.y + box!.height).toBeLessThanOrEqual(VIEWPORT_HEIGHT)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)

    await page.waitForTimeout(1000)
    expect(await chartShift(page)).toBe(0)

    // Control: push the charts down on purpose; it must be measured.
    await page.evaluate(() => {
      const figure = document
        .getElementById('charts')
        ?.closest('section')
        ?.querySelector('figure')
      const spacer = document.createElement('div')
      spacer.style.height = '200px'
      figure?.before(spacer)
    })
    await expect.poll(() => chartShift(page)).toBeGreaterThan(0)
  })
}

// #176: a period that spans two months ("Feb 26 – Mar 3, 2024") came out
// of Node's Intl with thin spaces round the dash and out of Chrome's with
// plain ones, so hydrating the group page failed with React #418. The
// Office Lunch sample spans Feb 7 – Mar 6 (by day); moving its first
// lunch to Jan 24 makes the chart weekly, and its biggest one to Feb 29
// makes the week of Feb 26 the highest.
test('a highest week across two months hydrates without errors', async ({
  page,
  baseURL,
}) => {
  needsDb()
  const guest = await seededGuest()
  const groupId = guest.groups.grp_office_lunch
  const moved = await sql(
    `update public.expenses
        set occurred_on = case description
          when 'Thai Palace lunch' then date '2024-01-24'
          when 'Sushi lunch' then date '2024-02-29' end
      where group_id = $1
        and description in ('Thai Palace lunch', 'Sushi lunch')
      returning id`,
    [groupId],
  )
  expect(moved).toHaveLength(2)

  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${groupId}`)
  const overTime = page.getByRole('figure', { name: 'Spending over time' })
  await expect(overTime).toContainText('Highest week:')
  // Hydration runs after the text is there: give React time to report.
  await page.waitForLoadState('networkidle')
  expect(problems.filter((p) => /hydrat|#418/i.test(p))).toEqual([])
  await expect(overTime).toContainText(
    'Highest week: Feb 26\u2009–\u2009Mar 3, 2024, $120.80.',
  )
})
