import { expect, test, type Locator, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'
import { expectNoAxeViolations } from './support/axe'

// #88: the full date behind an activity row's date. Read-only, as the
// shared owner on Trip to Japan (its rows carry fixed 2024 dates).
test.beforeEach(needsStack)

async function openJapan(page: Page, baseURL: string | undefined) {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
}

const dates = (page: Page) =>
  page.getByRole('region', { name: 'Activity' }).locator('time')
const tip = (time: Locator) => time.locator('[data-full-day]')

async function center(l: Locator) {
  const box = (await l.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

// WCAG 1.4.13 (hoverable): the pointer can travel from the date onto the
// full date without it disappearing on the way.
test('the full date stays up while the pointer moves from the date onto it', async ({
  page,
  baseURL,
  browserName,
}) => {
  await openJapan(page, baseURL)
  const time = dates(page).first()
  await time.hover()
  await expect(tip(time)).toBeVisible()
  const from = await center(time)
  const to = await center(tip(time))
  // Straight up, in 1px steps, so every point between the two is crossed.
  await page.mouse.move(from.x, to.y, {
    steps: Math.ceil(from.y - to.y),
  })
  await expect(tip(time)).toBeVisible()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await expect(tip(time)).toBeVisible()
  // The full date shown (#22: axe on every state; axe runs in Chromium).
  if (browserName === 'chromium') await expectNoAxeViolations(page)
})

// A date near the right edge of a narrow screen: its full date is seen
// whole (the list clips its rows: overflow hidden). At 320px with 200%
// text (WCAG 1.4.4) every date sits far enough right.
test('at 320px with 200% text the right-most full date is shown whole', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await openJapan(page, baseURL)
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
  const lefts = await dates(page).evaluateAll((ts) =>
    ts.map((t) => t.getBoundingClientRect().left),
  )
  const index = lefts.indexOf(Math.max(...lefts))
  const time = dates(page).nth(index)
  await time.scrollIntoViewIfNeeded()
  await time.hover()
  await expect(tip(time)).toBeVisible()
  expect(await fullyShown(time)).toBe(true)
})

/** Is all of the full date's bubble really on screen: the middle of each
 * edge (inset past the rounded corners) is in the viewport and hit-tests
 * to the bubble, so nothing clips or covers it. */
async function fullyShown(time: Locator) {
  return tip(time)
    .locator('> span')
    .evaluate((bubble) => {
      const b = bubble.getBoundingClientRect()
      const x = (b.left + b.right) / 2
      const y = (b.top + b.bottom) / 2
      const points = [
        [b.left + 2, y],
        [b.right - 2, y],
        [x, b.top + 2],
        [x, b.bottom - 2],
      ]
      return points.every(([px, py]) => {
        const hit = document.elementFromPoint(px, py)
        return hit !== null && bubble.contains(hit)
      })
    })
}

// The last row scrolled up to the top of the viewport: no room above the
// date, so the full date goes below it, past the bottom of the list,
// and must still be seen whole.
test('the last row near the top of the viewport: the full date is shown whole', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL)
  // Room to scroll the last row up to the top.
  await page.addStyleTag({ content: 'body { padding-bottom: 100vh }' })
  const time = dates(page).last()
  await time.evaluate((t) => {
    window.scrollBy(0, t.getBoundingClientRect().top - 6)
  })
  await time.hover()
  await expect(tip(time)).toBeVisible()
  expect(await fullyShown(time)).toBe(true)
})

// Focus stays on the row while the window narrows: the full date follows.
test('the full date follows a resize while focus stays on its row', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 700, height: 800 })
  await openJapan(page, baseURL)
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
  const row = page
    .getByRole('region', { name: 'Activity' })
    .locator('summary[data-row-focus]')
    .nth(2)
  const time = row.locator('time')
  await row.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(row).toBeFocused()
  await expect(tip(time)).toBeVisible()
  await page.setViewportSize({ width: 320, height: 800 })
  await time.evaluate((t) => t.scrollIntoView({ block: 'center' }))
  await expect(row).toBeFocused()
  await expect(tip(time)).toBeVisible()
  await expect.poll(() => fullyShown(time)).toBe(true)
})

/** Keyboard focus on the nth expense row (focus-visible shows its date). */
async function focusRow(page: Page, n: number) {
  const row = page
    .getByRole('region', { name: 'Activity' })
    .locator('summary[data-row-focus]')
    .nth(n)
  await row.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(row).toBeFocused()
  return row
}

// Focus stays on a row scrolled out of view: its full date must not stay
// pinned to the viewport edge over other content, and comes back with it,
// even after an Escape pressed while it was out of view.
test('the full date hides while its focused row is out of view, and Escape then dismisses nothing', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await openJapan(page, baseURL)
  const row = await focusRow(page, 2)
  const time = row.locator('time')
  await time.evaluate((t) => t.scrollIntoView({ block: 'center' }))
  await expect(tip(time)).toBeVisible()
  // Scroll the row well below the bottom of the viewport.
  await time.evaluate((t) =>
    window.scrollBy(0, t.getBoundingClientRect().top - 2 * innerHeight),
  )
  await expect(row).toBeFocused()
  await expect(tip(time)).toBeHidden()
  await time.evaluate((t) => t.scrollIntoView({ block: 'center' }))
  await expect(tip(time)).toBeVisible()
  await expect.poll(() => fullyShown(time)).toBe(true)

  // Escape while it is out of view dismisses nothing (nothing was shown):
  // it still comes back with its row.
  await time.evaluate((t) =>
    window.scrollBy(0, t.getBoundingClientRect().top - 2 * innerHeight),
  )
  await expect(tip(time)).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
  await time.evaluate((t) => t.scrollIntoView({ block: 'center' }))
  await expect(tip(time)).toBeVisible()
  await expect.poll(() => fullyShown(time)).toBe(true)
})

// Escape dismisses the full date of the focused row; moving the pointer
// over something unrelated must not bring it back (only that row's own
// hover or focus does, placed and followed again).
test('after Escape, unrelated pointer movement keeps the full date hidden', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openJapan(page, baseURL)
  const row = await focusRow(page, 2)
  const time = row.locator('time')
  await time.evaluate((t) => t.scrollIntoView({ block: 'center' }))
  await expect(tip(time)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tip(time)).toBeHidden()
  await page.getByRole('heading', { name: 'Activity' }).hover()
  await page.mouse.move(5, 5, { steps: 5 })
  await expect(row).toBeFocused()
  await expect(tip(time)).toBeHidden()
  // Its own date's hover brings it back, placed whole and followed.
  await time.hover()
  await expect(tip(time)).toBeVisible()
  await expect.poll(() => fullyShown(time)).toBe(true)
  await page.mouse.wheel(0, 60)
  await expect.poll(() => fullyShown(time)).toBe(true)
})
