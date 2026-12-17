import AxeBuilder from '@axe-core/playwright'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsStack, signedInAccount } from './support/auth'
import { seededGuest, signInAs } from './support/guest'

// #18 part C: the guest's save prompts. A quiet sidebar note, and a nudge
// from the third confirmed ledger change until it's dismissed. Chromium
// only: each run writes for real (a fresh guest per test).
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

const PROMPT =
  "You're using a guest account. Save it with Google or email to keep your groups on any device."
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

const nav = (page: Page) => page.getByRole('navigation', { name: 'Groups' })
const nudge = (page: Page) =>
  page.getByRole('region', { name: 'Save your guest account' })
const activity = (page: Page) => page.getByRole('region', { name: 'Activity' })
const live = (page: Page) =>
  page.locator('p.sr-only[aria-live="polite"]', { hasText: PROMPT })

async function addExpense(page: Page) {
  const description = `Nudge ${randomUUID().slice(0, 8)}`
  await page.locator('#add-expense-button').click()
  await page.getByLabel('Amount', { exact: true }).fill('10')
  await page.getByLabel('Description').fill(description)
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(activity(page).getByText(description)).toHaveCount(1)
}

test('a guest: the sidebar note always, the nudge from the third change until dismissed', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups['grp_japan_2024']}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()

  const note = nav(page).getByRole('complementary', { name: 'Guest account' })
  await expect(note).toContainText(PROMPT)
  await expect(
    note.getByRole('link', { name: 'Save your demo' }),
  ).toHaveAttribute('href', '/sign-up')

  // Two adds, then a delete: three changes.
  await addExpense(page)
  await addExpense(page)
  await expect(nudge(page)).toHaveCount(0)
  await activity(page).getByText('JR Pass (7-day)', { exact: true }).click()
  await page.getByRole('button', { name: 'Delete JR Pass (7-day)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this expense?' })
  await dialog.getByRole('button', { name: 'Delete expense' }).click()
  await expect(dialog).toBeHidden()

  await expect(nudge(page)).toContainText(PROMPT)
  await expect(live(page)).toHaveCount(1)
  // It never takes focus: the delete flow keeps its own target.
  expect(
    await nudge(page).evaluate((el) => el.contains(document.activeElement)),
  ).toBe(false)
  await expect(
    nudge(page).getByRole('link', { name: 'Save your demo' }),
  ).toHaveAttribute('href', '/sign-up')
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations).toEqual([])

  // Still there on another visit, unannounced.
  await page.reload()
  await expect(nudge(page)).toBeVisible()
  await expect(live(page)).toHaveCount(0)

  await nudge(page)
    .getByRole('button', { name: 'Dismiss the reminder to save your demo' })
    .click()
  await expect(nudge(page)).toHaveCount(0)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeFocused()

  // Dismissed for good: a reload and a fourth change don't bring it back.
  await page.reload()
  await addExpense(page)
  await expect(nudge(page)).toHaveCount(0)
  await expect(note).toBeVisible()
})

test('an account gets neither prompt', async ({ page, context, baseURL }) => {
  const { cookies } = await signedInAccount('nudge-account')
  await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL! })))
  await page.goto('/groups/new')
  await expect(nav(page)).toBeVisible()
  await expect(page.getByText(PROMPT)).toHaveCount(0)
})
