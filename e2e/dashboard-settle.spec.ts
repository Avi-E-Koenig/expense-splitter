import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #9: recording settlements from the group page's balances, as the settler
// guests dashboard.setup.ts made (one per test: these record for real).
// Chromium only: the other engines would write into the same guests.
//
// In the seeded Trip to Japan you (Alex Chen) are owed +$216.46, so the
// rows that can settle read "<name> paid you". The other members' nets
// aren't restated here: each test reads the amount the form prefills
// (the pair's cap) and works from that.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

const JAPAN = 'grp_japan_2024'

function settler(index: number): Guest {
  return dashboardGuests().settlers[index]!
}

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

const sheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Record a payment' })
const balances = (page: Page) =>
  page.getByRole('region', { name: 'Member balances' })
const card = (page: Page) => page.getByRole('region', { name: 'Your balance' })

/** "12.34" → cents, for the arithmetic below. */
const cents = (text: string) => Math.round(Number(text) * 100)
const usd = (c: number) =>
  `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`

for (const [width, index] of [
  [375, 0],
  [1280, 1],
] as const) {
  test(`settles in two payments at ${width}px: partial, then the rest`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await openJapan(page, baseURL, settler(index))
    await expect(card(page)).toContainText('+$216.46')

    // The first member who owes you: their row's shortcut.
    const shortcut = balances(page)
      .getByRole('button', { name: / paid you$/ })
      .first()
    const label = (await shortcut.textContent())!
    const debtor = label.replace(/ paid you$/, '')
    const shortcutId = await shortcut.getAttribute('id')
    await shortcut.click()
    await expect(sheet(page)).toBeVisible()
    await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
    const cap = cents(
      await page.getByLabel('Amount', { exact: true }).inputValue(),
    )
    expect(cap).toBeGreaterThan(1000)
    await expect(sheet(page)).toContainText(`Up to ${usd(cap)}`)

    // More than the cap: explained, nothing sent.
    await page
      .getByLabel('Amount', { exact: true })
      .fill(((cap + 1) / 100).toFixed(2))
    await page
      .getByRole('button', { name: 'Record payment', exact: true })
      .click()
    await expect(page.getByLabel('Amount', { exact: true })).toBeFocused()
    await expect(sheet(page)).toContainText(`At most ${usd(cap)}`)

    // A partial payment: $10.00.
    await page.getByLabel('Amount', { exact: true }).fill('10')
    await page
      .getByRole('button', { name: 'Record payment', exact: true })
      .click()
    await expect(sheet(page)).toBeHidden()
    const first = `Settlement recorded: ${debtor} paid you $10.00.`
    await expect(
      page.locator('p:not(.sr-only)').getByText(first, { exact: false }),
    ).toBeVisible()
    // The live region says it too, with what's left.
    await expect(
      page.locator('p[aria-live="polite"]', { hasText: 'Settlement recorded' }),
    ).toContainText(
      `${first} Up to ${usd(cap - 1000)} more can be settled between you and ${debtor}.`,
    )
    await expect(card(page)).toContainText('+$206.46')
    await expect(page.locator(`#${shortcutId}`)).toBeFocused()
    const activity = page.getByRole('region', { name: 'Activity' })
    await expect(activity.getByRole('listitem').first()).toContainText(
      `${debtor} paid Alex Chen`,
    )
    await expect(activity.getByRole('listitem').first()).toContainText('$10.00')
    await expect(
      page.getByRole('list', { name: 'Payments being recorded' }),
    ).toBeHidden()

    // The rest: prefilled with what's left, then square.
    await page.locator(`#${shortcutId}`).click()
    await expect(page.getByLabel('Amount', { exact: true })).toHaveValue(
      ((cap - 1000) / 100).toFixed(2),
    )
    await page
      .getByRole('button', { name: 'Record payment', exact: true })
      .click()
    await expect(sheet(page)).toBeHidden()
    await expect(
      page.locator('p[aria-live="polite"]', { hasText: 'Settlement recorded' }),
    ).toContainText(/(is settled up|You're settled up)\.$/)
    // Your net after both: what you were owed less what they paid.
    const left = 21646 - cap
    await expect(card(page)).toContainText(
      left === 0 ? 'You are settled up' : `+${usd(left)}`,
    )
  })
}

test('records a payment between two other members from the general button', async ({
  page,
  baseURL,
}) => {
  await openJapan(page, baseURL, settler(2))
  await page.getByRole('button', { name: 'Record a payment' }).click()
  await expect(sheet(page)).toBeVisible()
  const from = page.getByLabel('From (who paid)')
  const to = page.getByLabel('To (who was paid)')
  // Pick a debtor and a creditor other than you, from what the options say.
  const options = await from.locator('option').allTextContents()
  const debtor = options.find((o) => / owes \$/.test(o) && !/\(you/.test(o))
  const creditor = options.find(
    (o) => / is owed \$/.test(o) && !/\(you/.test(o),
  )
  test.skip(!debtor || !creditor, 'no third-party pair in the seed')
  await from.selectOption({ label: debtor! })
  await to.selectOption({ label: creditor! })
  await page.getByLabel('Amount', { exact: true }).fill('0.01')
  await page
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  await expect(sheet(page)).toBeHidden()
  const name = (o: string) => o.replace(/:.*$/, '')
  await expect(
    page.locator('p[aria-live="polite"]', { hasText: 'Settlement recorded' }),
  ).toContainText(
    `Settlement recorded: ${name(debtor!)} paid ${name(creditor!)} $0.01.`,
  )
  // Focus back on the button that opened it.
  await expect(
    page.getByRole('button', { name: 'Record a payment' }),
  ).toBeFocused()
})
