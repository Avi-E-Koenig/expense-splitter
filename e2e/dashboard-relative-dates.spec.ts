import { expect, test, type Locator, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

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
})

// The list clips its rows (overflow hidden, rounded corners): a date near
// the right edge of a narrow screen must keep its full date inside it. At
// 320px with 200% text (WCAG 1.4.4) every date sits far enough right.
test('at 320px with 200% text the right-most full date stays inside the list', async ({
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
  const inside = await tip(time).evaluate((el) => {
    const list = el.closest('ul')!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return {
      left: box.left >= list.left - 0.5,
      right: box.right <= list.right + 0.5,
      top: box.top >= list.top - 0.5,
      viewport: box.right <= document.documentElement.clientWidth + 0.5,
    }
  })
  expect(inside).toEqual({ left: true, right: true, top: true, viewport: true })
})
