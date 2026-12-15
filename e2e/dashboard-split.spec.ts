import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { hasSplitTypes } from './support/db'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #10: exact, percentage and shares splits saved for real, one splitter
// guest per test. Skipped until save_expense takes split types (L1's
// migration). Chromium only: the other engines would write into the same
// guests.

test.beforeEach(needsStack)
test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
  test.skip(!(await hasSplitTypes()), 'save_expense has no split types yet')
})

const JAPAN = 'grp_japan_2024'
const MEMBERS = ['Alex Chen', 'Jordan Park', 'Sam Rivera', 'Taylor Kim']

async function open(page: Page, baseURL: string | undefined, guest: Guest) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups[JAPAN]}?add=expense`)
  const sheet = page.getByRole('region', { name: 'Add an expense' })
  await expect(sheet).toBeVisible()
  return sheet
}

const field = (page: Page, name: string, noun: string) =>
  page.getByRole('textbox', { name: `${name} ${noun}`, exact: true })

async function choose(page: Page, method: string, amount: string) {
  const description = `${method} ${randomUUID().slice(0, 8)}`
  await page.getByLabel('Amount').fill(amount)
  await page.getByLabel('Description').fill(description)
  await page.getByText(/^Details:/).click()
  await page.getByRole('button', { name: 'Split equally', exact: true }).click()
  await page
    .getByRole('radiogroup', { name: 'Split method' })
    .getByRole('radio', { name: method })
    .check()
  return description
}

async function saved(page: Page, description: string, badge: string) {
  const row = page
    .getByRole('region', { name: 'Activity' })
    .getByRole('listitem')
    .filter({ hasText: description })
  await expect(row).toBeVisible()
  await expect(row.getByText(badge, { exact: true })).toBeVisible()
  return row
}

test('shares: 2/1/1/0, with a $0.00 share, end to end', async ({
  page,
  baseURL,
}) => {
  await open(page, baseURL, dashboardGuests().splitters[0]!)
  const description = await choose(page, 'Shares', '80')
  for (const [name, v] of [
    ['Alex Chen', '2'],
    ['Jordan Park', '1'],
    ['Sam Rivera', '1'],
    ['Taylor Kim', '0'],
  ]) {
    await field(page, name, 'shares').fill(v)
  }
  await expect(page.getByText('4 shares in total')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()
  await saved(page, description, 'Shares')
})

test('percentages: blocked at 95%, saved at 100%', async ({
  page,
  baseURL,
}) => {
  await open(page, baseURL, dashboardGuests().splitters[1]!)
  const description = await choose(page, 'Percentages', '100')
  for (const [i, v] of ['40', '30', '20', '5'].entries()) {
    await field(page, MEMBERS[i]!, 'percentage').fill(v)
  }
  await expect(page.getByText('95% of 100% · 5% left')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.getByText('Percentages must add up to 100%. Currently: 95%.'),
  ).toBeVisible()
  await expect(field(page, 'Alex Chen', 'percentage')).toBeFocused()
  await field(page, 'Taylor Kim', 'percentage').fill('10')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await saved(page, description, 'Percentage')
})

test('exact amounts, one of them $0', async ({ page, baseURL }) => {
  await open(page, baseURL, dashboardGuests().splitters[2]!)
  const description = await choose(page, 'Exact amounts', '65.40')
  for (const [i, v] of ['0', '16.35', '16.35', '32.70'].entries()) {
    await field(page, MEMBERS[i]!, 'amount').fill(v)
  }
  await expect(
    page.getByText('Allocated $65.40 of $65.40 · all allocated'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()
  await saved(page, description, 'Exact')
})
