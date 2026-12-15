import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { hasEditRpcs } from './support/edits'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #11: edit and delete expenses, delete settlements, as the editor guests
// dashboard.setup.ts made (one per test: these write for real). Chromium
// only. Skipped until the stack has the #11 RPCs.

test.beforeEach(needsStack)
test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
  test.skip(!(await hasEditRpcs()), 'the #11 RPCs are not migrated yet')
})

const JAPAN = 'grp_japan_2024'
const editor = (i: number): Guest => dashboardGuests().editors[i]!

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

const activity = (page: Page) => page.getByRole('region', { name: 'Activity' })
const yourBalance = (page: Page) =>
  page.getByRole('region', { name: 'Your balance' })
const editSheet = (page: Page) =>
  page.getByRole('region', { name: 'Edit expense' })

async function expand(page: Page, description: string) {
  await activity(page).getByText(description, { exact: true }).click()
}

test('edit: the row and the balance change at once and persist', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, editor(0))
  const before = await yourBalance(page).textContent()
  await expand(page, 'JR Pass (7-day)')
  await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
  const sheet = editSheet(page)
  const amount = sheet.getByLabel('Amount')
  await expect(amount).toHaveValue('236.50')
  await expect(amount).toBeFocused()
  await amount.fill('300')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(activity(page)).toContainText('$300.00')
  await expect(sheet).toBeHidden()
  const optimistic = await yourBalance(page).textContent()
  expect(optimistic).not.toBe(before)
  // Focus back on Edit for that expense.
  await expect(
    page.getByRole('button', { name: 'Edit JR Pass (7-day)' }),
  ).toBeFocused()
  // The server's numbers agree with the optimistic ones.
  await page.reload()
  await expect(activity(page)).toContainText('$300.00')
  await expect(yourBalance(page)).toHaveText(optimistic!)
})

test('delete an expense: confirm names it, focus moves on, balances follow', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, editor(1))
  const before = await yourBalance(page).textContent()
  await expand(page, 'JR Pass (7-day)')
  await page.getByRole('button', { name: 'Delete JR Pass (7-day)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this expense?' })
  await expect(dialog).toContainText('JR Pass (7-day), $236.50')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Delete expense' }).click()
  await expect(dialog).toBeHidden()
  await expect(
    activity(page).getByText('JR Pass (7-day)', { exact: true }),
  ).toHaveCount(0)
  // It was the last row: focus goes to the list heading.
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeFocused()
  const optimistic = await yourBalance(page).textContent()
  expect(optimistic).not.toBe(before)
  await page.reload()
  await expect(
    activity(page).getByText('JR Pass (7-day)', { exact: true }),
  ).toHaveCount(0)
  await expect(yourBalance(page)).toHaveText(optimistic!)
})

test('delete a settlement', async ({ page, baseURL }) => {
  await openJapan(page, baseURL, editor(2))
  const before = await yourBalance(page).textContent()
  const del = page.getByRole('button', {
    name: 'Delete settlement: Jordan Park paid Alex Chen (you)',
  })
  await del.click()
  const dialog = page.getByRole('dialog', { name: 'Delete this settlement?' })
  await expect(dialog).toContainText('The payment of $150.00 will be removed')
  await dialog.getByRole('button', { name: 'Delete settlement' }).click()
  await expect(del).toHaveCount(0)
  const optimistic = await yourBalance(page).textContent()
  expect(optimistic).not.toBe(before)
  await page.reload()
  await expect(del).toHaveCount(0)
  await expect(yourBalance(page)).toHaveText(optimistic!)
})

test('conflict: the second save sees the first, keeps its draft, and can overwrite', async ({
  browser,
  page,
  baseURL,
}) => {
  const guest = editor(3)
  await openJapan(page, baseURL, guest)
  await expand(page, 'JR Pass (7-day)')
  await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
  await editSheet(page).getByLabel('Amount').fill('250')

  // Meanwhile, the same expense is renamed in another tab.
  const other = await browser.newContext()
  const tab = await other.newPage()
  await openJapan(tab, baseURL, guest)
  await expand(tab, 'JR Pass (7-day)')
  await tab.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
  await editSheet(tab).getByLabel('Description').fill('JR Pass (renamed)')
  await editSheet(tab).getByRole('button', { name: 'Save changes' }).click()
  await expect(editSheet(tab)).toBeHidden()
  await other.close()

  await editSheet(page).getByRole('button', { name: 'Save changes' }).click()
  const panel = page.getByRole('group', { name: 'Conflicting change' })
  await expect(panel).toBeFocused()
  const table = panel.getByRole('table')
  await expect(table.getByRole('row', { name: /Description/ })).toContainText(
    'JR Pass (renamed)',
  )
  await expect(table.getByRole('row', { name: /Amount/ })).toContainText(
    '$236.50',
  )
  await expect(editSheet(page).getByLabel('Amount')).toHaveValue('250')

  await panel.getByRole('button', { name: 'Save mine anyway' }).click()
  await expect(editSheet(page)).toBeHidden()
  await page.reload()
  // Mine won: my amount and my (the original) description.
  await expect(activity(page)).toContainText('JR Pass (7-day)')
  await expect(activity(page)).toContainText('$250.00')
  await expect(activity(page)).not.toContainText('JR Pass (renamed)')
})
