import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #14: combined filters on the seeded Trip to Japan (read-only: shared
// guests, as in dashboard.spec.ts).

test.beforeEach(needsStack)

async function open(page: Page, baseURL: string | undefined, query = '') {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}${query}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  return `/groups/${owner.groups.grp_japan_2024}`
}

const activityRows = (page: Page) =>
  page.getByRole('region', { name: 'Activity' }).getByRole('listitem')

test("'Food & Drink in March paid by Alex' narrows the list and the breakdown, not the balances", async ({
  page,
  baseURL,
}) => {
  const path = await open(page, baseURL)
  const balance = page.getByRole('region', { name: 'Your balance' })
  const balanceBefore = await balance.textContent()
  await expect(activityRows(page)).toHaveCount(15) // 13 expenses + 2 settlements
  await expect(page.getByRole('status', { name: 'Filter results' })).toBeEmpty() // no announcement on load

  await page.getByText('Filter expenses').click()
  const form = page.getByRole('form', { name: 'Filter expenses' })
  await form.getByLabel('Category').selectOption('Food & Drink')
  await form.getByLabel('From').fill('2024-03-01')
  await form.getByLabel('To').fill('2024-03-31')
  await form.getByLabel('Member', { exact: true }).selectOption({
    label: 'Alex Chen (you)',
  })
  await form.getByLabel('Member’s part').selectOption('Paid')
  await form.getByRole('button', { name: 'Apply filters' }).click()

  await expect(page).toHaveURL(
    new RegExp(
      `${path}\\?category=Food\\+%26\\+Drink&from=2024-03-01&to=2024-03-31&member=[0-9a-f-]{36}&role=payer$`,
    ),
  )
  await expect(activityRows(page)).toHaveCount(1)
  await expect(activityRows(page)).toContainText('Izakaya dinner in Dotonbori')
  await expect(
    page.getByRole('status', { name: 'Filter results' }),
  ).toContainText('1 expense, $')
  await expect(
    page.getByRole('status', { name: 'Filter results' }),
  ).toContainText(
    'Food & Drink · Mar 1, 2024 – Mar 31, 2024 · paid by Alex Chen',
  )
  const breakdown = page.getByRole('list', { name: /Category totals/ })
  await expect(breakdown.getByRole('listitem')).toHaveCount(1)
  await expect(breakdown).toContainText('Food & Drink')
  await expect(breakdown).toContainText('100%')
  // The charts (#15) follow the same filters.
  await expect(
    page
      .getByRole('region', { name: 'Spending' })
      .getByRole('figure', { name: 'Spending over time' }),
  ).toContainText('across 1 expense')
  // Balances are the whole group's, filtered or not.
  await expect(balance).toHaveText(balanceBefore!)

  // The URL is the state: a reload shows the same.
  await page.reload()
  await expect(activityRows(page)).toHaveCount(1)
  await expect(
    page.getByRole('form', { name: 'Filter expenses' }).getByLabel('Category'),
  ).toHaveValue('Food & Drink')

  await page.getByRole('link', { name: 'Clear filters' }).click()
  await expect(page).toHaveURL(new RegExp(`${path}$`))
  await expect(activityRows(page)).toHaveCount(15)
})

test('a member as participant includes what others paid; settlements leave', async ({
  page,
  baseURL,
}) => {
  await open(page, baseURL)
  await page.getByText('Filter expenses').click()
  const form = page.getByRole('form', { name: 'Filter expenses' })
  await form
    .getByLabel('Member', { exact: true })
    .selectOption({ label: 'Taylor Kim' })
  await form.getByLabel('Member’s part').selectOption('Shared')
  await form.getByRole('button', { name: 'Apply filters' }).click()
  // Taylor shares every expense but the Osaka Castle entry.
  await expect(activityRows(page)).toHaveCount(12)
})

test('a non-canonical query redirects; an inverted range is explained', async ({
  page,
  baseURL,
}) => {
  const path = await open(
    page,
    baseURL,
    '?category=&from=&role=any&to=2024-03-20',
  )
  await expect(page).toHaveURL(new RegExp(`${path}\\?to=2024-03-20$`))

  await page.goto(`${path}?from=2024-03-25&to=2024-03-20`)
  await expect(
    page.getByText('The start date is after the end date'),
  ).toBeVisible()
  await expect(page.getByLabel('From')).toHaveAttribute('aria-invalid', 'true')
  // Neither date applies: everything shows.
  await expect(activityRows(page)).toHaveCount(15)
})

test('keyboard: focus stays on Apply, an inverted range focuses From, a removed chip focuses the result', async ({
  page,
  baseURL,
}) => {
  const path = await open(page, baseURL)
  await page.getByText('Filter expenses').focus()
  await page.keyboard.press('Enter') // open the disclosure
  const form = page.getByRole('form', { name: 'Filter expenses' })
  await form.getByLabel('Category').focus()
  await form.getByLabel('Category').selectOption('Food & Drink')
  const apply = form.getByRole('button', { name: 'Apply filters' })
  await apply.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/category=Food/)
  await expect(activityRows(page)).toHaveCount(4)
  await expect(apply).toBeFocused()

  await form.getByLabel('From').fill('2024-03-25')
  await form.getByLabel('To').fill('2024-03-20')
  await apply.focus()
  await page.keyboard.press('Enter')
  await expect(
    page.getByText('The start date is after the end date'),
  ).toBeVisible()
  await expect(form.getByLabel('From')).toBeFocused()
  await expect(form.getByLabel('From')).toHaveAccessibleDescription(
    /start date is after the end date/,
  )

  // Emptying every field and applying keeps the form open around Apply.
  await form.getByLabel('Category').selectOption('')
  await form.getByLabel('From').fill('')
  await form.getByLabel('To').fill('')
  await apply.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`${path}$`))
  await expect(activityRows(page)).toHaveCount(15)
  await expect(apply).toBeVisible()
  await expect(apply).toBeFocused()

  // Removing a chip keeps the other filters and unrelated params (a
  // neutral one: ?add=expense would open the sheet, which takes focus;
  // the unit tests cover that param).
  await page.goto(`${path}?ref=e2e&category=Food+%26+Drink&from=2024-03-20`)
  const chips = page.getByRole('list', { name: 'Active filters' })
  const remove = chips.getByRole('link', { name: 'Remove Food & Drink' })
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`${path}\\?ref=e2e&from=2024-03-20$`))
  await expect(
    page.getByText(/^\d+ expenses?, .* · from Mar 20, 2024$/),
  ).toBeFocused()
})
