import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { parseCsvStrict } from './support/csv'
import {
  addOtherExpense,
  addPagedGroup,
  PAGED_EXPENSES,
  pagedName,
} from './support/db'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #166 (story 92, FM's "don't load every expense"): a group of 64
// expenses and 2 settlements (e2e/support/db.ts addPagedGroup) loads its
// activity 25 rows at a time, while the balances, settle-up and the CSV
// still cover the whole ledger. Each test adds its own group to its own
// guest (the write tests change theirs). Chromium only.

test.beforeEach(needsStack)
test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'one engine: the paging is engine-free')
})

const TOTAL = PAGED_EXPENSES + 2
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const pager = (i: number): Guest => dashboardGuests().pagers[i]!

const activity = (page: Page) => page.getByRole('region', { name: 'Activity' })
const rows = (page: Page) => activity(page).locator('li[data-row]')
const loadMore = (page: Page) =>
  activity(page).getByRole('button', { name: 'Load more' })
const yourBalance = (page: Page) =>
  page.getByRole('region', { name: 'Your balance' })

/** Server Action POSTs (Load more is one), counted from now on. */
function countActions(page: Page) {
  const seen = { count: 0 }
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.headers()['next-action']) {
      seen.count++
    }
  })
  return seen
}

/**
 * Until React hydrates it, "Load more" is the server's inert HTML and a
 * click on it is lost (seen on CI). Wait for its React props.
 */
async function hydrated(page: Page) {
  await expect
    .poll(() =>
      loadMore(page).evaluate((el) =>
        Object.keys(el).some((k) => k.startsWith('__reactProps')),
      ),
    )
    .toBe(true)
}

async function openPaged(page: Page, baseURL: string | undefined, i: number) {
  const guest = pager(i)
  const name = `Paged group ${i}`
  const groupId = await addPagedGroup(guest.userId, name)
  await signInAs(page.context(), baseURL, guest)
  const path = `/groups/${groupId}`
  const response = await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await hydrated(page)
  return { path, response, groupId }
}

test('the first load ships the first page only; balances and settle-up cover the whole ledger', async ({
  page,
  baseURL,
}) => {
  const actions = countActions(page)
  const { response } = await openPaged(page, baseURL, 0)
  // The document (HTML and the streamed RSC payload in it) carries the
  // first 25 rows and nothing past them.
  const html = await response!.text()
  for (let i = PAGED_EXPENSES; i > PAGED_EXPENSES - 25; i--) {
    expect(html).toContain(pagedName(i))
  }
  for (let i = PAGED_EXPENSES - 25; i >= 1; i--) {
    expect(html, `${pagedName(i)} is past the first page`).not.toContain(
      pagedName(i),
    )
  }
  expect(html).not.toContain('Paged settlement')
  await expect(rows(page)).toHaveCount(25)
  await expect(rows(page).first()).toContainText(pagedName(64))
  await expect(rows(page).last()).toContainText(pagedName(40))
  // Counts, balances and settle-up: the whole ledger (+$0.22 needs every
  // row: the expenses alone are +$0.32).
  await expect(activity(page)).toContainText('64 expenses · 2 settlements')
  await expect(activity(page)).toContainText(`Showing 25 of ${TOTAL}`)
  await expect(yourBalance(page)).toContainText('+$0.22')
  await expect(
    page.getByRole('region', { name: 'Suggested settlements' }),
  ).toContainText('$0.22')
  await page.waitForLoadState('networkidle')
  expect(actions.count, 'no request for more rows until asked').toBe(0)
})

test('Load more: 25 more each time, announced, focus on the first new row, axe clean', async ({
  page,
  baseURL,
}) => {
  await openPaged(page, baseURL, 0)
  const actions = countActions(page)
  const live = activity(page).locator('[aria-live="polite"]')
  await expect(live).toBeAttached()

  await loadMore(page).focus()
  await page.keyboard.press('Enter')
  await expect(rows(page)).toHaveCount(50)
  expect(actions.count).toBe(1)
  await expect(live).toHaveText(`25 more loaded. Showing 50 of ${TOTAL}.`)
  await expect(activity(page)).toContainText(`Showing 50 of ${TOTAL}`)
  // Focus on the first row added: Tab carries on through the new rows.
  await expect(
    activity(page).locator('summary', { hasText: pagedName(39) }),
  ).toBeFocused()
  await expect(rows(page).last()).toContainText(pagedName(15))
  const { violations } = await new AxeBuilder({ page })
    .include('section[aria-labelledby="activity"]')
    .withTags(TAGS)
    .analyze()
  expect(violations).toEqual([])

  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(TOTAL)
  await expect(live).toHaveText(`16 more loaded. Showing ${TOTAL} of ${TOTAL}.`)
  await expect(loadMore(page)).toHaveCount(0)
  await expect(activity(page)).toContainText('Paged settlement in')
  await expect(rows(page).last()).toContainText(pagedName(1))
  // Each row once: keyset pages neither overlap nor skip.
  const keys = await rows(page).evaluateAll((lis) =>
    lis.map((li) => li.getAttribute('data-row')),
  )
  expect(new Set(keys).size).toBe(TOTAL)
})

test('filters page over the whole ledger; the CSV still has every row', async ({
  page,
  baseURL,
}) => {
  const { path } = await openPaged(page, baseURL, 1)
  // Every expense, not the 25 shown.
  const link = activity(page).getByRole('link', { name: /^Download CSV/ })
  await expect(link).toHaveAccessibleName(
    `Download CSV of the ${PAGED_EXPENSES} expenses listed`,
  )
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    link.click(),
  ])
  const csv = parseCsvStrict(
    (await readFile((await file.path())!)).toString('utf8').slice(1),
  )
  expect(csv).toHaveLength(PAGED_EXPENSES + 1)

  // Food & Drink: the 32 even ones, found on the server, not among the
  // rows the browser had.
  await page.goto(`${path}?category=${encodeURIComponent('Food & Drink')}`)
  await expect(rows(page)).toHaveCount(25)
  await expect(activity(page)).toContainText('32 expenses · 0 settlements')
  await expect(activity(page)).toContainText('Showing 25 of 32')
  await hydrated(page)
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(32)
  await expect(loadMore(page)).toHaveCount(0)
  await expect(rows(page).last()).toContainText(pagedName(2))
  const names = await rows(page).locator('summary').allTextContents()
  for (const text of names) {
    const n = Number(/Paged (\d+)/.exec(text)![1])
    expect(n % 2, text).toBe(0)
  }
})

test('editing a row on page 2 keeps the loaded rows and moves the balance', async ({
  page,
  baseURL,
}) => {
  const { groupId } = await openPaged(page, baseURL, 2)
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(50)
  // Someone else's write lands on page 2 meanwhile (Paged 32's day).
  await addOtherExpense(groupId, 'Paged elsewhere', '2024-02-01')
  const name = pagedName(30) // you paid $10.60: +$5.30 for you
  await activity(page).getByText(name, { exact: true }).click()
  await page.getByRole('button', { name: `Edit ${name}` }).click()
  const sheet = page.getByRole('dialog', { name: 'Edit expense' })
  await sheet.getByLabel('Amount', { exact: true }).fill('20.60')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(sheet).toBeHidden()
  // $20.60: +$10.30 for you, $5.00 more.
  await expect(yourBalance(page)).toContainText('+$5.22')
  await expect(
    activity(page).locator('li', { hasText: name }).first(),
  ).toContainText('$20.60')
  // After the refresh the list read its rows again, at the new revision:
  // through the same last row, so the other write shows up too.
  await page.waitForLoadState('networkidle')
  await expect(activity(page)).toContainText('Paged elsewhere')
  await expect(rows(page)).toHaveCount(51)
  await expect(rows(page).last()).toContainText(pagedName(15))
  await expect(page.getByRole('button', { name: `Edit ${name}` })).toBeFocused()
  await page.reload()
  await expect(rows(page)).toHaveCount(25)
  await expect(yourBalance(page)).toContainText('+$5.22')
})

test('deleting a row on page 2 drops it once and keeps the place', async ({
  page,
  baseURL,
}) => {
  await openPaged(page, baseURL, 3)
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(50)
  const name = pagedName(30)
  await activity(page).getByText(name, { exact: true }).click()
  await page.getByRole('button', { name: `Delete ${name}` }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this expense?' })
  await dialog.getByRole('button', { name: 'Delete expense' }).click()
  await expect(activity(page).getByText(name, { exact: true })).toHaveCount(0)
  // Through the same last row (Paged 15): one fewer.
  await page.waitForLoadState('networkidle')
  await expect(rows(page)).toHaveCount(49)
  await expect(rows(page).last()).toContainText(pagedName(15))
  await expect(activity(page)).toContainText('63 expenses · 2 settlements')
  await expect(activity(page)).toContainText(`Showing 49 of ${TOTAL - 1}`)
  // Your $10.60 is gone, and the +$5.30 it gave you.
  await expect(yourBalance(page)).toContainText('$5.08')
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(TOTAL - 1)
})

test('a new expense joins the top of a list with later pages loaded, once', async ({
  page,
  baseURL,
}) => {
  await openPaged(page, baseURL, 4)
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(50)
  await page.locator('#add-expense-button').click()
  await page.getByLabel('Amount', { exact: true }).fill('4')
  await page.getByLabel('Description').fill('Paged newest')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Add an expense' }),
  ).toBeHidden()
  // You paid $4.00 split two ways: +$2.00.
  await expect(yourBalance(page)).toContainText('+$2.22')
  await page.waitForLoadState('networkidle')
  await expect(rows(page).first()).toContainText('Paged newest')
  await expect(page.getByText('Paged newest', { exact: true })).toHaveCount(1)
  await expect(rows(page)).toHaveCount(51)
  await expect(rows(page).last()).toContainText(pagedName(15))
})

test('Load more after the ledger changed reads every row shown again: no gap, no repeat', async ({
  page,
  baseURL,
}) => {
  const { groupId } = await openPaged(page, baseURL, 1)
  // Lands among the rows already shown (Paged 50's day): appending the
  // next page to the old rows would miss it.
  await addOtherExpense(groupId, 'Paged meanwhile', '2024-02-19')
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(51)
  await expect(activity(page)).toContainText('Paged meanwhile')
  await expect(rows(page).last()).toContainText(pagedName(15))
  const keys = await rows(page).evaluateAll((lis) =>
    lis.map((li) => li.getAttribute('data-row')),
  )
  expect(new Set(keys).size).toBe(51)
  await expect(activity(page)).toContainText(`Showing 51 of ${TOTAL + 1}`)
})

test('a concurrent write that moves the balances: Load more shows its row only with the balances that hold it, and deleting it puts them back', async ({
  page,
  baseURL,
}) => {
  const { groupId } = await openPaged(page, baseURL, 0)
  const settle = page.getByRole('region', { name: 'Suggested settlements' })
  await expect(yourBalance(page)).toContainText('+$0.22')
  // Robin paid $20.00 for both, among the rows shown: you owe $10.00 more.
  await addOtherExpense(groupId, 'Paged shared', '2024-02-19', 'shared')
  await loadMore(page).click()
  await expect(rows(page)).toHaveCount(51)
  const row = activity(page).getByText('Paged shared', { exact: true })
  await expect(row).toBeVisible()
  await expect(yourBalance(page)).toContainText('$9.78')
  await expect(settle).toContainText('$9.78')
  await expect(activity(page)).toContainText(`Showing 51 of ${TOTAL + 1}`)
  await row.click()
  await page.getByRole('button', { name: 'Delete Paged shared' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this expense?' })
  await dialog.getByRole('button', { name: 'Delete expense' }).click()
  await expect(row).toHaveCount(0)
  await expect(yourBalance(page)).toContainText('+$0.22')
  await expect(settle).toContainText('$0.22')
  await page.waitForLoadState('networkidle')
  await expect(rows(page)).toHaveCount(50)
  await page.reload()
  await expect(yourBalance(page)).toContainText('+$0.22')
})
