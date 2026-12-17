import { randomUUID } from 'node:crypto'
import { expect, test, type Page, type Route } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #8: adding an equal-split expense from the group page, as the writer
// guests dashboard.setup.ts made (one per test: these save for real).
// Chromium only: the other engines would write into the same guests.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

const JAPAN = 'grp_japan_2024'

function writer(index: number): Guest {
  return dashboardGuests().writers[index]!
}

async function openJapan(
  page: Page,
  baseURL: string | undefined,
  guest: Guest,
) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups[JAPAN]}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
}

const sheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Add an expense' })
const activity = (page: Page) => page.getByRole('region', { name: 'Activity' })
const addButton = (page: Page) => page.locator('#add-expense-button')

/** The visible notice (the live region repeats it for screen readers). */
const notice = (page: Page, text: string) =>
  page.locator('p:not(.sr-only)').getByText(text, { exact: true })

/** A description no other test (or earlier run) uses. */
const unique = (label: string) => `${label} ${randomUUID().slice(0, 8)}`

async function fill(page: Page, amount: string, description: string) {
  await page.getByLabel('Amount', { exact: true }).fill(amount)
  await page.getByLabel('Description').fill(description)
}

/** The save Server Action: a POST to the page with a Next-Action header. */
function onSave(page: Page, handler: (route: Route) => Promise<void>) {
  return page.route('**/groups/**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST' && request.headers()['next-action']) {
      await handler(route)
    } else {
      await route.fallback()
    }
  })
}

// The save flow at each layout, each with its own guest (their balances
// change). Below lg the sticky Add button opens the form, and focus goes
// back to it.
for (const [width, index] of [
  [375, 0],
  [768, 5],
  [1280, 6],
] as const) {
  test(`adds an expense at ${width}px: closes, returns focus, updates the balances`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await openJapan(page, baseURL, writer(index))
    const card = page.getByRole('region', { name: 'Your balance' })
    await expect(card).toContainText('+$216.46')

    const wide = width >= 1024
    const invoker = page.locator(
      wide ? '#add-expense-button' : '#add-expense-button-mobile',
    )
    await invoker.click()
    await expect(page).toHaveURL(/\?add=expense$/)
    await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
    const description = unique('Ramen')
    // $40.00 between the group's 4 members, you paid: +$30.00 for you.
    await fill(page, '40', description)
    await page.getByRole('button', { name: 'Save expense' }).click()

    await expect(sheet(page)).toBeHidden()
    await expect(page).not.toHaveURL(/add=expense/)
    await expect(invoker).toBeFocused()
    await expect(notice(page, `Saved ${description}, $40.00.`)).toBeVisible()
    await expect(activity(page).getByText(description)).toHaveCount(1)
    await expect(card).toContainText('+$246.46')
    if (wide) {
      // The sidebar reads its net from the same ledger.
      await expect(
        page
          .getByRole('navigation', { name: 'Groups' })
          .getByRole('link', { name: /Trip to Japan/ }),
      ).toContainText('$246.46')
    }

    // Closing replaced the ?add entry: Back leaves it closed.
    await page.goBack()
    await expect(sheet(page)).toBeHidden()
  })
}

test('Back closes the form and Forward reopens it', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, writer(1))
  await addButton(page).click()
  await expect(sheet(page)).toBeVisible()
  await page.goBack()
  await expect(sheet(page)).toBeHidden()
  await page.goForward()
  await expect(sheet(page)).toBeVisible()
  // Esc closes and hands focus back.
  await page.getByLabel('Amount', { exact: true }).press('Escape')
  await expect(sheet(page)).toBeHidden()
  await expect(addButton(page)).toBeFocused()
})

test('a double click saves once', async ({ page, baseURL }) => {
  await openJapan(page, baseURL, writer(2))
  await addButton(page).click()
  const description = unique('Taxi')
  await fill(page, '12.50', description)
  let posts = 0
  await onSave(page, async (route) => {
    posts++
    await route.continue()
  })
  await page.getByRole('button', { name: 'Save expense' }).dblclick()
  await expect(notice(page, `Saved ${description}, $12.50.`)).toBeVisible()
  expect(posts).toBe(1)
  await page.reload()
  await expect(activity(page).getByText(description)).toHaveCount(1)

  // #88: dated today (the form's default), in the browser's own day. The
  // full date is spoken, and shown on hover and on keyboard focus.
  const row = activity(page).getByRole('listitem').filter({
    hasText: description,
  })
  const time = row.locator('time')
  await expect(time.getByText('Today', { exact: true })).toBeVisible()
  await expect(time.locator('.sr-only')).toHaveText(/^Today, \w+day, /)
  const full = time.locator('[data-full-day]')
  await expect(full).toBeHidden()
  await time.hover()
  await expect(full).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(full).toBeHidden()
  await row.locator('summary').focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(full).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(full).toBeHidden()
})

test('a lost answer after the save committed: Try again adds it once', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, writer(3))
  await addButton(page).click()
  const description = unique('Hotel')
  await fill(page, '200', description)
  // The server saves it, then the answer never arrives.
  await onSave(page, async (route) => {
    await route.fetch()
    await route.abort('failed')
  })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.getByText(/couldn't confirm the save/).first(),
  ).toBeVisible()
  await expect(page.getByText('Not confirmed')).toBeVisible()
  await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('200')

  await page.unroute('**/groups/**')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(notice(page, `Saved ${description}, $200.00.`)).toBeVisible()
  await page.reload()
  await expect(activity(page).getByText(description)).toHaveCount(1)
})

test('a failed send keeps what was typed and survives a reload', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, writer(4))
  await addButton(page).click()
  const description = unique('Museum')
  await fill(page, '18', description)
  // Nothing reaches the server.
  await onSave(page, (route) => route.abort('failed'))
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.getByText(/couldn't confirm the save/).first(),
  ).toBeVisible()

  // Closed, the notice offers a way back in, with a 44px target.
  await page.getByLabel('Amount', { exact: true }).press('Escape')
  const review = page.getByRole('button', { name: 'Review it' })
  const box = (await review.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await review.click()
  await expect(sheet(page)).toBeVisible()

  // The unconfirmed request is remembered across a reload.
  await page.unroute('**/groups/**')
  await page.reload()
  await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('18.00')
  await expect(page.getByLabel('Description')).toHaveValue(description)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(notice(page, `Saved ${description}, $18.00.`)).toBeVisible()
  await expect(activity(page).getByText(description)).toHaveCount(1)
})
