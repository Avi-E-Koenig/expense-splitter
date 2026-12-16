import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs, type Guest } from './support/guest'

// #26: settle-up suggestions. Sarah's Birthday is one payment from
// square (Chloe owes Ben; Olivia and Marcus are at 0): recording
// the suggestion settles it. Writes as the last settler guest, Chromium
// only; the a11y checks read the owner's Trip to Japan.

test.beforeEach(needsStack)

const region = (page: Page) =>
  page.getByRole('region', { name: 'Suggested settlements' })

async function open(
  page: Page,
  baseURL: string | undefined,
  guest: Guest,
  group: string,
) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups[group]}`)
}

test("recording the suggestion settles Sarah's Birthday to zero", async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
  const guests = dashboardGuests().settlers
  await open(page, baseURL, guests[guests.length - 1]!, 'grp_birthday')
  await expect(region(page)).toContainText(
    'Direct debts after netting and cycle cancellation',
  )
  // The only suggestion: Chloe pays Ben what squares them (the seed's
  // rounding decides the cents, so it's read, not restated).
  const record = region(page).getByRole('button', { name: /^Record: / })
  await expect(record).toHaveCount(1)
  const label = (await record.getAttribute('aria-label'))!
  const [, amount] = label.match(
    /^Record: Chloe Yun pays Ben Gutierrez \$(\d+\.\d\d)$/,
  )!
  await record.click()
  const sheet = page.getByRole('region', { name: 'Record a payment' })
  await expect(sheet.getByLabel('Amount', { exact: true })).toHaveValue(amount!)
  await sheet
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  await expect(
    region(page).getByText('All settled up!', { exact: true }),
  ).toBeVisible()
  await expect(
    page.locator('[aria-live="polite"]', {
      hasText: 'All settled up! Nobody owes anyone in this group.',
    }),
  ).toHaveCount(1)
  // The server agrees, and a fresh load shows it without announcing it.
  await page.reload()
  await expect(
    region(page).getByText('All settled up!', { exact: true }),
  ).toBeVisible()
  await expect(
    page.locator('[aria-live="polite"]', { hasText: 'All settled up!' }),
  ).toHaveCount(0)
})

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

for (const scheme of ['light', 'dark'] as const) {
  for (const [width, text] of [
    [1440, '100%'],
    [320, '200%'],
  ] as const) {
    test(`suggestions (${scheme}, ${width}px, ${text} text)`, async ({
      page,
      baseURL,
    }) => {
      const { owner } = dashboardGuests()
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme: scheme })
      await open(page, baseURL, owner, 'grp_japan_2024')
      if (text === '200%') {
        await page.addStyleTag({
          content: 'html { font-size: 200% !important }',
        })
      }
      await expect(region(page)).toBeVisible()
      await region(page).getByText('How we got this').click()
      const wide = await page.evaluate(() => {
        const width = document.documentElement.clientWidth
        return [...document.querySelectorAll('body *')]
          .filter((el) => el.getBoundingClientRect().right > width + 1)
          .map((el) => `${el.tagName} "${el.textContent?.slice(0, 20)}"`)
      })
      expect(wide).toEqual([])
      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations).toEqual([])
      // Keyboard: every Record button is reachable and named.
      const record = region(page).getByRole('button', { name: /^Record: / })
      expect(await record.count()).toBeGreaterThan(0)
      await record.first().focus()
      await expect(record.first()).toBeFocused()
    })
  }
}
