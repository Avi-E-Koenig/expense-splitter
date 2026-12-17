import { expect, test, type Page, type Route } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #11: edit and delete expenses, delete settlements, as the editor guests
// dashboard.setup.ts made (one per test: these write for real). Chromium
// only.

test.beforeEach(needsStack)
test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

const JAPAN = 'grp_japan_2024'
const editor = (i: number): Guest => dashboardGuests().editors[i]!

async function openGroup(
  page: Page,
  baseURL: string | undefined,
  guest: Guest,
  group: string,
  name: string,
) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups[group]}`)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

const openJapan = (page: Page, baseURL: string | undefined, guest: Guest) =>
  openGroup(page, baseURL, guest, JAPAN, 'Trip to Japan')

/** Server Action POSTs (the edit and delete calls) go through `handler`. */
function onAction(page: Page, handler: (route: Route) => Promise<void>) {
  return page.route('**/groups/**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST' && request.headers()['next-action']) {
      await handler(route)
    } else {
      await route.fallback()
    }
  })
}

const activity = (page: Page) => page.getByRole('region', { name: 'Activity' })
const yourBalance = (page: Page) =>
  page.getByRole('region', { name: 'Your balance' })
const editSheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Edit expense' })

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
  const amount = sheet.getByLabel('Amount', { exact: true })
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
  await editSheet(page).getByLabel('Amount', { exact: true }).fill('250')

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
  await expect(
    editSheet(page).getByLabel('Amount', { exact: true }),
  ).toHaveValue('250')

  await panel.getByRole('button', { name: 'Save mine anyway' }).click()
  await expect(editSheet(page)).toBeHidden()
  await page.reload()
  // Mine won: my amount and my (the original) description.
  await expect(activity(page)).toContainText('JR Pass (7-day)')
  await expect(activity(page)).toContainText('$250.00')
  await expect(activity(page)).not.toContainText('JR Pass (renamed)')
})

test('a seeded percentage split opens with its percentages and saves an edit', async ({
  page,
  baseURL,
}) => {
  await openGroup(
    page,
    baseURL,
    editor(4),
    'grp_office_lunch',
    'Office Lunch Crew',
  )
  await expand(page, 'Sushi lunch')
  await page.getByRole('button', { name: 'Edit Sushi lunch' }).click()
  const sheet = editSheet(page)
  await expect(sheet.getByLabel('Amount', { exact: true })).toHaveValue('89.20')
  await sheet.getByRole('button', { name: 'Split by percentages' }).click()
  const pct = (name: string) =>
    sheet.getByRole('textbox', { name: `${name} percentage`, exact: true })
  await expect(pct('Mia Torres')).toHaveValue('30')
  await expect(pct('Noah Williams')).toHaveValue('20')
  await pct('Mia Torres').fill('40')
  await pct('Noah Williams').fill('10')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(sheet).toBeHidden()
  await page.reload()
  await expand(page, 'Sushi lunch')
  await page.getByRole('button', { name: 'Edit Sushi lunch' }).click()
  await editSheet(page)
    .getByRole('button', { name: 'Split by percentages' })
    .click()
  await expect(pct('Mia Torres')).toHaveValue('40')
  await expect(pct('Noah Williams')).toHaveValue('10')
})

test('a seeded exact split is deleted with its shares', async ({
  page,
  baseURL,
}) => {
  await openGroup(page, baseURL, editor(5), 'grp_apt_4b', 'Apartment 4B')
  const before = await yourBalance(page).textContent()
  await expand(page, 'January rent')
  await page.getByRole('button', { name: 'Delete January rent' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this expense?' })
  await expect(dialog).toContainText('January rent, $3,600.00')
  await dialog.getByRole('button', { name: 'Delete expense' }).click()
  await expect(
    activity(page).getByText('January rent', { exact: true }),
  ).toHaveCount(0)
  const optimistic = await yourBalance(page).textContent()
  expect(optimistic).not.toBe(before)
  await page.reload()
  await expect(
    activity(page).getByText('January rent', { exact: true }),
  ).toHaveCount(0)
  await expect(yourBalance(page)).toHaveText(optimistic!)
})

test('while an edit is held in flight, the editor stays and the row waits', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, editor(6))
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  let posts = 0
  await onAction(page, async (route) => {
    posts++
    await held
    await route.continue()
  })
  await expand(page, 'JR Pass (7-day)')
  await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
  const sheet = editSheet(page)
  await sheet.getByLabel('Amount', { exact: true }).fill('210')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  // Not dismissible while the POST is held: Escape is ignored, Close is
  // disabled, and saving again sends nothing more.
  await page.keyboard.press('Escape')
  await expect(sheet).toBeVisible()
  await expect(
    sheet.getByRole('button', { name: 'Close the edit expense form' }),
  ).toBeDisabled()
  await sheet.getByRole('button', { name: /Sav/ }).click({ force: true })
  // The optimistic row shows the new amount; its controls wait.
  await expect(activity(page)).toContainText('$210.00')
  const edit = page.getByRole('button', { name: 'Edit JR Pass (7-day)' })
  const del = page.getByRole('button', { name: 'Delete JR Pass (7-day)' })
  for (const button of [edit, del]) {
    await expect(button).toBeDisabled()
    await expect(button).toHaveAccessibleDescription(
      'Saving changes to this expense…',
    )
  }
  expect(posts).toBe(1)
  // No other sheet replaces it meanwhile: Add expense, Record a payment
  // and another expense's Edit all leave the editor (and the URL) as is.
  // By keyboard: on a phone the sheet covers them, but Tab reaches them.
  for (const name of ['Add expense', 'Record a payment']) {
    await page.getByRole('button', { name }).first().focus()
    await page.keyboard.press('Enter')
  }
  await expect(sheet).toBeVisible()
  expect(new URL(page.url()).searchParams.get('add')).toBeNull()
  await expect(
    page.locator('p[aria-live="polite"]', {
      hasText: 'Wait until the open edit has saved.',
    }),
  ).toHaveCount(1)
  await activity(page)
    .locator('summary', { hasText: 'Izakaya dinner in Dotonbori' })
    .focus()
  await page.keyboard.press('Enter')
  const other = page.getByRole('button', { name: /^Edit Izakaya dinner/ })
  await expect(other).toBeDisabled()
  await expect(other).toHaveAccessibleDescription(
    'Wait until the open edit has saved.',
  )
  release()
  // Answered: the editor closes itself, and both come back.
  await expect(sheet).toBeHidden()
  await expect(edit).toBeEnabled()
  await expect(del).toBeEnabled()
  expect(posts).toBe(1)
  await page.unroute('**/groups/**')
  await page.reload()
  await expect(activity(page)).toContainText('$210.00')
})

test('a refusal of a held save lands on the open editor, focused on its field', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, editor(7))
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  // Held, then forged into a real refusal: an empty description.
  await onAction(page, async (route) => {
    await held
    const body = route.request().postData() ?? ''
    await route.continue({
      postData: body.replace(/"p_description":"[^"]*"/, '"p_description":""'),
    })
  })
  await expand(page, 'JR Pass (7-day)')
  await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
  const sheet = editSheet(page)
  await sheet.getByLabel('Amount', { exact: true }).fill('220')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeVisible()
  await expect(activity(page)).toContainText('$220.00')
  release()
  await expect(sheet.getByLabel('Description')).toBeFocused()
  // Rolled back: the row is the server's again.
  await expect(activity(page)).toContainText('$236.50')
  await expect(activity(page)).not.toContainText('$220.00')
  await expect(
    sheet.getByRole('button', { name: 'Close the edit expense form' }),
  ).toBeEnabled()
})
