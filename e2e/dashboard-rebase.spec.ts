import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { parseCsvStrict } from './support/csv'
import { bumpRevision } from './support/db'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #20's owner flow (docs/fx.md §9) against the real RPCs, with the market
// snapshots dashboard.setup.ts writes (EUR fresh, GBP only stale, CHF
// missing). Each test changes the currency of its own guest's Trip to
// Japan (USD), so it runs in Chromium only.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

function halfEven(n: bigint, d: bigint): bigint {
  const q = n / d
  const r = n - q * d
  if (2n * r > d || (2n * r === d && q % 2n === 1n)) return q + 1n
  return q
}

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

function rebaser(index: number): Guest {
  return dashboardGuests().rebasers[index]!
}

async function openSettings(
  page: Page,
  baseURL: string | undefined,
  i: number,
) {
  await signInAs(page.context(), baseURL, rebaser(i))
  await page.goto(`/groups/${rebaser(i).groups.grp_japan_2024}/settings`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Group settings' }),
  ).toBeVisible()
}

const section = (page: Page) =>
  page.getByRole('region', { name: 'Change currency' })
const history = (page: Page) =>
  page.getByRole('region', { name: 'Currency history' })

test('market rate: preview every balance, confirm, history and rows follow', async ({
  page,
  baseURL,
}) => {
  await openSettings(page, baseURL, 0)
  await expect(page.getByLabel('Currency', { exact: true })).toBeDisabled()
  await section(page).getByLabel('New currency').selectOption('EUR')
  await section(page).getByRole('button', { name: 'Preview' }).click()
  await expect(
    section(page).getByText('1 USD = 0.8 EUR', { exact: true }),
  ).toBeVisible()
  await expect(section(page).getByText(/Market rate, updated/)).toBeVisible()
  const table = section(page).getByRole('table')
  await expect(table.getByRole('columnheader')).toHaveText([
    'Member',
    'Now (USD)',
    'After (EUR)',
  ])
  expect(await table.getByRole('row').count()).toBeGreaterThan(2)
  await expect(
    section(page).getByText(/more times after this\.$/),
  ).toBeVisible()
  const { violations } = await new AxeBuilder({ page })
    .include('main')
    .withTags(TAGS)
    .analyze()
  expect(violations, 'preview open').toEqual([])

  await section(page).getByRole('button', { name: 'Change to EUR' }).click()
  await expect(
    section(page).getByText('The group’s currency is now EUR.'),
  ).toBeVisible()
  await expect(page.getByLabel('Currency', { exact: true })).toHaveValue('EUR')
  await expect(history(page).getByText('USD → EUR')).toBeVisible()
  await expect(
    history(page).getByText('1 USD = 0.8 EUR', { exact: true }),
  ).toBeVisible()
  await expect(
    history(page).getByText('Market rate', { exact: true }),
  ).toBeVisible()

  // A JPY row saved against USD: its rate stays as saved, the amount is
  // shown in EUR.
  await page.goto(`/groups/${rebaser(0).groups.grp_japan_2024}`)
  const activity = page.getByRole('region', { name: 'Activity' })
  // Hidden inside the closed details; the screen-reader text names the
  // currency in full.
  await expect(
    activity
      .getByText(/^Converted to EUR\s*Euro after a currency change$/)
      .first(),
  ).toBeAttached()

  // The CSV's group column follows: in EUR, each USD row at 0.8
  // (half-even on the cent), the figure the balances use.
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    activity.getByRole('link', { name: /^Download CSV/ }).click(),
  ])
  const rows = parseCsvStrict(
    (await readFile((await file.path())!)).toString('utf8').slice(1),
  )
  expect(rows[0]![4]).toBe('Amount (EUR)')
  const usd = rows.slice(1).filter((r) => r[3] === 'USD')
  expect(usd.length).toBeGreaterThan(0)
  for (const r of usd) {
    const cents = BigInt(r[2]!.replace('.', ''))
    expect(BigInt(r[4]!.replace('.', '')), r[1]).toBe(halfEven(cents * 8n, 10n))
  }
})

test('no market rate: a typed rate, recorded as manual', async ({
  page,
  baseURL,
}) => {
  await openSettings(page, baseURL, 1)
  await section(page).getByLabel('New currency').selectOption('CHF')
  await section(page).getByRole('button', { name: 'Preview' }).click()
  const rate = section(page).getByRole('textbox', { name: /^Rate:/ })
  await expect(rate).toBeFocused()
  await expect(rate).toHaveAccessibleDescription(
    /There’s no market rate for this pair/,
  )
  await rate.fill('0.9')
  await section(page).getByRole('button', { name: 'Preview' }).click()
  await expect(
    section(page).getByText('1 USD = 0.9 CHF', { exact: true }),
  ).toBeVisible()
  await expect(
    section(page).getByText('Manual rate', { exact: true }),
  ).toBeVisible()
  await section(page).getByRole('button', { name: 'Change to CHF' }).click()
  await expect(
    section(page).getByText('The group’s currency is now CHF.'),
  ).toBeVisible()
  await expect(
    history(page).getByText('Manual rate', { exact: true }),
  ).toBeVisible()
})

test('a write after the preview: the confirm is refused and the preview redone', async ({
  page,
  baseURL,
}) => {
  await openSettings(page, baseURL, 2)
  await section(page).getByLabel('New currency').selectOption('EUR')
  await section(page).getByRole('button', { name: 'Preview' }).click()
  await expect(
    section(page).getByText('1 USD = 0.8 EUR', { exact: true }),
  ).toBeVisible()
  await bumpRevision(rebaser(2).groups.grp_japan_2024!)
  await section(page).getByRole('button', { name: 'Change to EUR' }).click()
  // The refusal is said on its own, and a fresh preview replaces the old
  // one, with focus on it.
  await expect(
    section(page).getByRole('status').filter({ hasText: /\S/ }).first(),
  ).toHaveText(
    'The group changed since this preview. Check the new numbers, then confirm again.',
  )
  await expect(
    section(page).getByRole('heading', { name: 'Preview: USD to EUR' }),
  ).toBeFocused()
  await section(page).getByRole('button', { name: 'Change to EUR' }).click()
  await expect(
    section(page).getByText('The group’s currency is now EUR.'),
  ).toBeVisible()
})

test('a rebase under an open editor (#173): reviewed before any save, then composed into the new currency', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL })
  const page = await context.newPage()
  await signInAs(context, baseURL, rebaser(3))
  const group = rebaser(3).groups.grp_japan_2024!
  const row = 'Izakaya dinner in Dotonbori'
  const editor = page.getByRole('dialog', { name: 'Edit expense' })
  await page.goto(`/groups/${group}`)
  await expect(page).toHaveTitle(/Trip to Japan/)
  await page.locator('summary', { hasText: row }).click()
  await page.getByRole('button', { name: `Edit ${row}` }).click()
  await expect(editor).toBeVisible()
  await expect(editor.getByText(/Saved rate kept/)).toBeVisible()

  // Meanwhile, in another tab: the group moves to EUR, and someone edits
  // the same expense.
  const other = await context.newPage()
  await other.goto(`/groups/${group}/settings`)
  await section(other).getByLabel('New currency').selectOption('EUR')
  await section(other).getByRole('button', { name: 'Preview' }).click()
  await section(other).getByRole('button', { name: 'Change to EUR' }).click()
  await expect(
    section(other).getByText('The group’s currency is now EUR.'),
  ).toBeVisible()
  await other.goto(`/groups/${group}`)
  await other.locator('summary', { hasText: row }).click()
  await other.getByRole('button', { name: `Edit ${row}` }).click()
  const otherEditor = other.getByRole('dialog', { name: 'Edit expense' })
  await otherEditor.getByLabel(/^Notes/).fill('Theirs')
  await otherEditor.getByRole('button', { name: 'Save changes' }).click()
  await expect(otherEditor).toBeHidden()
  await other.close()

  // Back in the first tab: the save conflicts, the page refreshes, and the
  // rebase it brings is said before anything can be saved.
  await editor.getByLabel('Description').fill(`${row}!`)
  await editor.getByRole('button', { name: 'Save changes' }).click()
  const notice = editor.getByRole('group', { name: 'Currency changed' })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText(
    'The group’s currency changed to EUR while you were editing.',
  )
  const conflict = editor.getByRole('group', { name: 'Conflicting change' })
  await expect(conflict).toContainText(/Saving yours keeps their saved rate/)
  await expect(conflict).toContainText(
    /converted to EUR after a currency change/,
  )
  // axe's document-title check flakes while a sheet re-renders (#139).
  await expect(page).toHaveTitle(/Trip to Japan/)
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, 'rebase notice and conflict').toEqual([])
  await conflict.getByRole('button', { name: 'Save mine anyway' }).click()
  await expect(notice).toBeFocused()
  await notice.getByRole('button', { name: 'Continue editing' }).click()
  await expect(notice).toBeHidden()
  // Composed into EUR: the ≈ preview is in euros.
  await expect(editor.getByText(/≈ €/).first()).toBeVisible()
  await conflict.getByRole('button', { name: 'Save mine anyway' }).click()
  await expect(editor).toBeHidden()
  await expect(page.locator('summary', { hasText: `${row}!` })).toBeVisible()
  await context.close()
})

test('a rebase in another tab before the save: the server refuses the typed rate, the editor asks for a review (#173)', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL })
  const page = await context.newPage()
  await signInAs(context, baseURL, rebaser(4))
  const group = rebaser(4).groups.grp_japan_2024!
  const row = 'Izakaya dinner in Dotonbori'
  const editor = page.getByRole('dialog', { name: 'Edit expense' })
  await page.goto(`/groups/${group}`)
  await expect(page).toHaveTitle(/Trip to Japan/)
  await page.locator('summary', { hasText: row }).click()
  await page.getByRole('button', { name: `Edit ${row}` }).click()
  await expect(editor).toBeVisible()
  // A JPY→USD rate, typed while the group is in USD.
  await editor.getByRole('button', { name: 'Edit rate' }).click()
  const rate = editor.getByLabel(/^Exchange rate/)
  await rate.fill('0.007')

  // Another tab moves the group to EUR; this page doesn't know yet.
  const other = await context.newPage()
  await other.goto(`/groups/${group}/settings`)
  await section(other).getByLabel('New currency').selectOption('EUR')
  await section(other).getByRole('button', { name: 'Preview' }).click()
  await section(other).getByRole('button', { name: 'Change to EUR' }).click()
  await expect(
    section(other).getByText('The group’s currency is now EUR.'),
  ).toBeVisible()
  await other.close()

  // Refused before anything is written: never read as JPY→EUR 0.007.
  await editor.getByRole('button', { name: 'Save changes' }).click()
  const notice = editor.getByRole('group', { name: 'Currency changed' })
  await expect(notice).toContainText(
    'The group’s currency changed to EUR while you were editing.',
  )
  await expect(notice).toBeFocused()
  const go = notice.getByRole('button', { name: 'Continue editing' })
  await expect(go).toBeEnabled()
  // axe's document-title check flakes while a sheet re-renders (#139).
  await expect(page).toHaveTitle(/Trip to Japan/)
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, 'refused by the server').toEqual([])
  await go.click()
  await expect(notice).toBeHidden()
  await expect(rate).toHaveValue('')
  await rate.fill('0.006')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toBeHidden()
  // Saved against EUR at the rate typed for it: ¥42,600 × 0.006.
  await expect(
    page.locator('summary', { hasText: row }).getByText('≈ €255.60'),
  ).toBeVisible()
  await context.close()
})
