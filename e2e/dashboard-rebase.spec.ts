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
