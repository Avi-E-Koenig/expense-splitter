import { expect, test, type Page } from '@playwright/test'

// The charts on fixed data (app/e2e-fixtures/charts): a USD trip with 14
// expenses ($1,601.74) and one $500 settlement that no chart may count.

const spending = (page: Page) =>
  page.getByRole('group', { name: /^Spending per / })
const tooltip = (page: Page) => page.locator('[aria-hidden="true"].absolute')

test.beforeEach(async ({ page }) => {
  await page.goto('/e2e-fixtures/charts')
})

test('counts expenses only', async ({ page }) => {
  await expect(
    page.getByRole('figure', { name: 'Spending over time' }),
  ).toContainText('$1,601.74 across 14 expenses')
  await expect(
    page.getByRole('figure', { name: 'Spending by category' }),
  ).toContainText('$1,601.74 in 9 categories')
})

test('follows the active filters', async ({ page }) => {
  await page.getByRole('button', { name: 'Food & Drink' }).click()
  const slices = page
    .getByRole('group', { name: 'Categories' })
    .getByRole('img')
  await expect(slices).toHaveCount(1)
  await expect(slices).toHaveAttribute(
    'aria-label',
    'Food & Drink, $431.03 · 100% · 4 expenses',
  )

  await page.getByRole('button', { name: 'Nothing' }).click()
  await expect(page.getByText('No expenses match these filters.')).toHaveCount(
    3,
  )
})

test('keyboard: one tab stop, arrows between points, Escape hides the tooltip', async ({
  page,
}) => {
  const points = spending(page).getByRole('img')
  await points.first().focus()
  await expect(tooltip(page)).toContainText('Mar 15, 2024')
  await page.keyboard.press('ArrowRight')
  await expect(points.nth(1)).toBeFocused()
  await expect(tooltip(page)).toContainText('Mar 16, 2024')
  await page.keyboard.press('End')
  await expect(points.last()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)
  await expect(points.last()).toBeFocused()

  // Tab leaves the chart in one step: the next stop is its table button.
  await page.keyboard.press('Tab')
  await expect(
    page
      .getByRole('figure', { name: 'Spending over time' })
      .getByRole('button', { name: 'Show as table' }),
  ).toBeFocused()
})

test('hover tooltips can be hovered and dismissed with Escape', async ({
  page,
}) => {
  await page
    .getByRole('group', { name: 'Paid and share per member' })
    .getByRole('img', { name: 'Alex Chen, Paid $912.80' })
    .hover()
  await expect(tooltip(page)).toContainText('Paid $912.80')

  // The pointer crosses onto the tooltip: it stays (WCAG 1.4.13 hoverable).
  await tooltip(page).hover()
  await page.waitForTimeout(400)
  await expect(tooltip(page)).toContainText('Paid $912.80')

  // Nothing has focus, and Escape still dismisses it.
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)
})

test.describe('touch', () => {
  test.use({ hasTouch: true })

  test('a tap shows the tooltip', async ({ page }) => {
    // Mid-ring on the first slice (Accommodation, 0–35% of the turn): a
    // slice's bounding-box centre can fall in the donut's hole.
    await page
      .getByRole('group', { name: 'Categories' })
      .tap({ position: { x: 183, y: 74 } })
    await expect(tooltip(page)).toContainText('Accommodation')
  })
})

test('the table gives the same numbers', async ({ page }) => {
  const figure = page.getByRole('figure', { name: 'Paid vs share' })
  await figure.getByRole('button', { name: 'Show as table' }).click()
  const row = figure.getByRole('row', { name: /Taylor Kim \(removed\)/ })
  await expect(row).toContainText('$65.20')
})

test('reduced motion turns transitions off', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  const durations = await page
    .locator('figure svg [class*="transition"]')
    .evaluateAll((marks) =>
      marks.map((m) => getComputedStyle(m).transitionDuration),
    )
  expect(durations.length).toBeGreaterThan(0)
  for (const d of durations) expect(d).toMatch(/^0s(, 0s)*$/)
})

test('charts render in both themes', async ({ page }) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    const fill = await page
      .getByRole('group', { name: 'Paid and share per member' })
      .locator('rect[fill="var(--series-1)"]')
      .first()
      .evaluate((el) => getComputedStyle(el).fill)
    expect(fill).toBe(
      scheme === 'light' ? 'rgb(37, 125, 224)' : 'rgb(51, 140, 237)',
    )
  }
})
