import AxeBuilder from '@axe-core/playwright'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { refreshCad, refreshKrw } from './support/db'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #12's entry UI against the real write RPCs and fx_pair, with the market
// snapshots dashboard.setup.ts writes (support/db.ts seedFxSnapshots):
// JPY, EUR, KRW and CAD fresh, GBP only in a stale snapshot, CHF missing. Each
// test saves for real, as its own guest, in Trip to Japan (USD).
// Chromium only: the other engines would write into the same guests.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

function fxer(index: number): Guest {
  return dashboardGuests().fxers[index]!
}

async function openJapan(page: Page, baseURL: string | undefined, i: number) {
  await signInAs(page.context(), baseURL, fxer(i))
  await page.goto(`/groups/${fxer(i).groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
}

const sheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Add an expense' })
const activity = (page: Page) => page.getByRole('region', { name: 'Activity' })
const amount = (page: Page) => page.getByLabel('Amount', { exact: true })
const currency = (page: Page) =>
  page.getByRole('combobox', { name: /^Currency:/ })
const rate = (page: Page) => page.getByLabel(/^Exchange rate/)
/** The visible text (a live region may repeat it for screen readers). */
const visible = (page: Page, text: string | RegExp) =>
  page.locator('p:not(.sr-only)').getByText(text)
const unique = (label: string) => `${label} ${randomUUID().slice(0, 8)}`

async function startExpense(
  page: Page,
  value: string,
  code: string,
  description: string,
) {
  await page.locator('#add-expense-button').click()
  await expect(sheet(page)).toBeVisible()
  await amount(page).fill(value)
  await page.getByLabel('Description').fill(description)
  await currency(page).selectOption(code)
}

/** The activity row for `description`, opened to its details. */
async function openRow(page: Page, description: string) {
  const row = activity(page).getByRole('listitem').filter({
    hasText: description,
  })
  await row.getByText(description).click()
  return row
}

test('a JPY expense: the preview, the save, the row in both currencies', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 0)
  const description = unique('Ramen')
  await startExpense(page, '2400', 'JPY', description)
  await expect(currency(page)).toHaveAccessibleName('Currency: Japanese Yen')
  await expect(sheet(page).getByText('≈ $15.00')).toBeVisible()
  await expect(sheet(page).getByText('1 JPY = 0.00625 USD')).toBeVisible()
  await expect(sheet(page).getByText(/^Market rate, updated/)).toBeVisible()
  await expect(amount(page)).toHaveAccessibleDescription(/≈ \$15\.00/)

  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(sheet(page)).toBeHidden()
  await expect(
    visible(page, `Saved ${description}, ¥2,400 (≈ $15.00).`),
  ).toBeVisible()
  await expect(visible(page, /Saved at the current rate/)).toHaveCount(0)
  const row = await openRow(page, description)
  await expect(row).toContainText('¥2,400')
  await expect(row).toContainText('≈ $15.00')
  await expect(row).toContainText('1 JPY = 0.00625 USD')
  await expect(row).toContainText(/· Market rate of /)
  await expect(row.getByText('Outdated rate')).toHaveCount(0)
})

test('an outdated rate warns, saves, and flags the row', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 1)
  const description = unique('Pub')
  await startExpense(page, '40', 'GBP', description)
  await expect(
    sheet(page).getByText(
      'Outdated: market rate from 5 days ago. You can still save: it will be marked outdated.',
    ),
  ).toBeVisible()
  await expect(sheet(page).getByText('≈ $50.00')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    visible(page, `Saved ${description}, £40.00 (≈ $50.00).`),
  ).toBeVisible()
  const row = activity(page).getByRole('listitem').filter({
    hasText: description,
  })
  await expect(row.getByText('Outdated rate')).toBeVisible()
  await openRow(page, description)
  await expect(row).toContainText('· outdated when saved')
})

test('no market rate: the rate is required, focused, then saved as manual', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 2)
  const description = unique('Fondue')
  await startExpense(page, '20', 'CHF', description)
  await expect(rate(page)).toBeVisible()
  await expect(rate(page)).toHaveAttribute('aria-required', 'true')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(rate(page)).toBeFocused()
  await expect(rate(page)).toHaveAccessibleDescription(
    /There is no market rate for this currency/,
  )
  await rate(page).fill('1.10')
  await expect(sheet(page).getByText('Manual rate')).toBeVisible()
  await expect(sheet(page).getByText('≈ $22.00')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    // Intl puts a no-break space after "CHF".
    visible(page, `Saved ${description}, CHF\u00a020.00 (≈ $22.00).`),
  ).toBeVisible()
  const row = await openRow(page, description)
  await expect(row).toContainText('1 CHF = 1.1 USD')
  await expect(row).toContainText('· Manual rate')
})

test('an override far from market warns but saves', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 3)
  const description = unique('Kiosk')
  await startExpense(page, '1000', 'JPY', description)
  await expect(sheet(page).getByText('≈ $6.25')).toBeVisible()
  await page.getByRole('button', { name: 'Edit rate' }).click()
  await rate(page).fill('1')
  await expect(rate(page)).toHaveAccessibleDescription(
    /far from the market rate \(1 JPY = 0\.00625 USD\)/,
  )
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    visible(page, `Saved ${description}, ¥1,000 (≈ $1,000.00).`),
  ).toBeVisible()
})

test('a rate refreshed between the preview and the save is announced', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 4)
  const description = unique('Bibimbap')
  await startExpense(page, '20000', 'KRW', description)
  // ₩20,000 at 0.0008 or 0.001 USD (refreshKrw toggles between the two).
  const before = sheet(page).getByText(/^≈ \$(16|20)\.00$/)
  await expect(before).toBeVisible()
  const previewed = (await before.textContent())!.replace('≈ ', '')
  const saved = previewed === '$16.00' ? '$20.00' : '$16.00'
  // The refresher lands a new snapshot; the form still shows the old.
  await refreshKrw()
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    visible(
      page,
      `Saved at the current rate: ${saved} (the preview said ${previewed}).`,
    ),
  ).toBeVisible()
})

test('a refused typed rate (forged past the form) focuses the rate field', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 5)
  const description = unique('Sushi')
  await startExpense(page, '3000', 'JPY', description)
  await page.getByRole('button', { name: 'Edit rate' }).click()
  await rate(page).fill('0.007')
  // The save's POST carries the rate the RPC refuses: MANUAL_RATE_INVALID.
  await page.route('**/groups/**', async (route) => {
    const request = route.request()
    const body = request.postData() ?? ''
    if (request.method() === 'POST' && body.includes('"p_manual_rate"')) {
      await route.continue({
        postData: body.replace(
          '"p_manual_rate":"0.007"',
          '"p_manual_rate":".5"',
        ),
      })
    } else await route.fallback()
  })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(rate(page)).toBeFocused()
  await expect(rate(page)).toHaveAccessibleDescription(/like 0\.0067/)
  await page.unroute('**/groups/**')
})

test('settle up in EUR: converted once, recorded, shown with its rate', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 6)
  const shortcut = page
    .getByRole('region', { name: 'Member balances' })
    .getByRole('button', { name: / paid you$/ })
    .first()
  const debtor = ((await shortcut.textContent()) ?? '').replace(
    / paid you$/,
    '',
  )
  await shortcut.click()
  await currency(page).selectOption('EUR')
  await expect(amount(page)).toHaveValue('')
  await amount(page).fill('10')
  const form = page.getByRole('dialog', { name: 'Record a payment' })
  await expect(form.getByText('≈ $12.50')).toBeVisible()
  await page
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  await expect(
    visible(
      page,
      new RegExp(
        `^Settlement recorded: ${debtor} paid you €10\\.00 \\(about \\$12\\.50\\)\\.`,
      ),
    ),
  ).toBeVisible()
  const row = activity(page)
    .getByRole('listitem')
    .filter({ hasText: '€10.00' })
    .first()
  await expect(row).toContainText('≈ $12.50')
  await expect(row).toContainText('1 EUR = 1.25 USD')
  await expect(row).toContainText('· Market rate of ')
})

test('a payment recorded at a rate refreshed after its preview is announced', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 7)
  await page
    .getByRole('region', { name: 'Member balances' })
    .getByRole('button', { name: / paid you$/ })
    .first()
    .click()
  await currency(page).selectOption('CAD')
  await amount(page).fill('10')
  const form = page.getByRole('dialog', { name: 'Record a payment' })
  // C$10 at 0.8 or 0.625 USD (refreshCad toggles between the two).
  const before = form.getByText(/^≈ \$(8\.00|6\.25)$/)
  await expect(before).toBeVisible()
  const previewed = (await before.textContent())!.replace('≈ ', '')
  const recorded = previewed === '$8.00' ? '$6.25' : '$8.00'
  // The refresher lands a new snapshot; the form still shows the old.
  await refreshCad()
  await page
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  const note = `Recorded at the current rate: ${recorded} (the preview said ${previewed}).`
  await expect(visible(page, note)).toBeVisible()
  await expect(page.locator('[aria-live="polite"].sr-only')).toContainText([
    note,
  ])
})

// #165 (stories 86/88): the editor's currency, against update_expense.
const editor = (page: Page) =>
  page.getByRole('dialog', { name: 'Edit expense' })
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

async function expectNoAxeViolations(page: Page, state: string) {
  // axe's document-title check flakes while a sheet re-renders (#139).
  await expect(page).toHaveTitle(/Trip to Japan/)
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

/** Its Edit button, opening the row first if it is closed. */
async function editRow(page: Page, description: string) {
  const button = page.getByRole('button', { name: `Edit ${description}` })
  // A row an edit saved stays open: clicking its summary would close it.
  if (!(await button.isVisible())) await openRow(page, description)
  await button.click()
  await expect(editor(page)).toBeVisible()
}

/** Save a foreign expense, then open it in the editor. */
async function editNew(
  page: Page,
  value: string,
  code: string,
  description: string,
  saved: string,
) {
  await startExpense(page, value, code, description)
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(visible(page, saved)).toBeVisible()
  await editRow(page, description)
}

test('editing a foreign expense keeps its rate; another currency takes the market one, the group one none', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 8)
  const description = unique('Onsen')
  await editNew(
    page,
    '2400',
    'JPY',
    description,
    `Saved ${description}, ¥2,400 (≈ $15.00).`,
  )
  await expect(currency(page)).toHaveValue('JPY')
  await expect(
    editor(page).getByText(/^Saved rate kept · Market rate of /),
  ).toBeVisible()
  await expect(editor(page).getByText('≈ $15.00')).toBeVisible()
  await expectNoAxeViolations(page, 'kept')
  await amount(page).fill('4800')
  await expect(editor(page).getByText('≈ $30.00')).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor(page)).toBeHidden()
  const row = activity(page).getByRole('listitem').filter({
    hasText: description,
  })
  await expect(row).toContainText('¥4,800')
  await expect(row).toContainText('≈ $30.00')

  // To EUR: the market pair (1.25), with the Edit rate control.
  await editRow(page, description)
  await currency(page).selectOption('EUR')
  await amount(page).fill('10')
  await expect(editor(page).getByText(/^Market rate, updated/)).toBeVisible()
  await expect(editor(page).getByText('≈ $12.50')).toBeVisible()
  await page.getByRole('button', { name: 'Edit rate' }).click()
  await rate(page).fill('1.5')
  await expect(editor(page).getByText('≈ $15.00')).toBeVisible()
  await expectNoAxeViolations(page, 'manual')
  // Back to JPY: the typed rate is gone and the saved one is back.
  await currency(page).selectOption('JPY')
  await expect(rate(page)).toHaveValue('')
  await expect(
    editor(page).getByText(/^Saved rate kept · Market rate of /),
  ).toBeVisible()
  await currency(page).selectOption('EUR')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor(page)).toBeHidden()
  await expect(row).toContainText('€10.00')
  await expect(row).toContainText('≈ $12.50')
  await expect(row).toContainText('1 EUR = 1.25 USD')

  // To the group's currency: no rate at all.
  await editRow(page, description)
  await currency(page).selectOption('USD')
  await expect(editor(page).getByText(/≈/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Edit rate' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor(page)).toBeHidden()
  await expect(row).toContainText('$10.00')
  await expect(row).not.toContainText('≈')
})

test('editing into a currency with no market rate requires one, then saves it as manual', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, 9)
  const description = unique('Ryokan')
  await editNew(
    page,
    '3000',
    'JPY',
    description,
    `Saved ${description}, ¥3,000 (≈ $18.75).`,
  )
  await currency(page).selectOption('CHF')
  await amount(page).fill('20')
  await expect(rate(page)).toBeVisible()
  await expect(rate(page)).toHaveAttribute('aria-required', 'true')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(rate(page)).toBeFocused()
  await expect(rate(page)).toHaveAccessibleDescription(
    /There is no market rate for this currency/,
  )
  await expectNoAxeViolations(page, 'rate required')
  await rate(page).fill('1.10')
  await expect(editor(page).getByText('≈ $22.00')).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor(page)).toBeHidden()
  const row = activity(page).getByRole('listitem').filter({
    hasText: description,
  })
  await expect(row).toContainText('≈ $22.00')
  await expect(row).toContainText('1 CHF = 1.1 USD')
  await expect(row).toContainText('· Manual rate')
})
