import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #180: the add, settle and edit sheets are dialogs. Below lg they slide
// up over the page and are modal (the page behind is inert, so Tab stays
// in the sheet); from lg they are a side column and Tab still reaches the
// dashboard. Read-only: the shared owner on Trip to Japan, nothing saved.
// Chromium only (the config ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function openJapan(page: Page, baseURL: string | undefined) {
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  await page.goto(`/groups/${owner.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
}

const SHEETS = [
  {
    name: 'Add an expense',
    close: 'Close the add expense form',
    open: (page: Page) =>
      page.getByRole('button', { name: 'Add expense' }).first().click(),
  },
  {
    name: 'Record a payment',
    close: 'Close the record payment form',
    open: (page: Page) =>
      page
        .getByRole('region', { name: 'Member balances' })
        .getByRole('button', { name: / paid you$/ })
        .first()
        .click(),
  },
  {
    name: 'Edit expense',
    close: 'Close the edit expense form',
    open: async (page: Page) => {
      await page
        .getByRole('region', { name: 'Activity' })
        .getByText('JR Pass (7-day)', { exact: true })
        .click()
      await page.getByRole('button', { name: 'Edit JR Pass (7-day)' }).click()
    },
  },
] as const

/** Whether focus is inside `sheet`, and where it is otherwise. */
async function focusIn(sheet: Locator) {
  return sheet.evaluate((el) => {
    const active = document.activeElement
    return el.contains(active)
      ? 'sheet'
      : (active?.outerHTML.slice(0, 80) ?? '')
  })
}

/** Focuses the sheet's last control (its submit button). */
async function focusLast(sheet: Locator) {
  await sheet.evaluate((el) => {
    const all = el.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, summary',
    )
    all[all.length - 1].focus()
  })
}

for (const scheme of ['light', 'dark'] as const) {
  test(`below lg (375px) each sheet is a modal dialog: Tab stays in it, axe is clean (${scheme})`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await page.emulateMedia({ colorScheme: scheme })
    await openJapan(page, baseURL)
    for (const s of SHEETS) {
      await s.open(page)
      const sheet = page.getByRole('dialog', { name: s.name })
      await expect(sheet).toHaveAttribute('aria-modal', 'true')
      await expect(sheet.getByLabel('Amount', { exact: true })).toBeFocused()
      // The dashboard behind is inert.
      expect(
        await page
          .getByRole('heading', { level: 1, name: 'Trip to Japan' })
          .evaluate((el) => Boolean(el.closest('[inert]'))),
      ).toBe(true)
      // Tab past the last control and Shift+Tab past the first never
      // leave the sheet.
      await focusLast(sheet)
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Tab')
        expect(await focusIn(sheet), `${s.name}: Tab ${i + 1}`).toBe('sheet')
      }
      await sheet.getByRole('button', { name: s.close }).focus()
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Shift+Tab')
        expect(await focusIn(sheet), `${s.name}: Shift+Tab ${i + 1}`).toBe(
          'sheet',
        )
      }
      // The client navigation streams the title back in: axe's
      // document-title check must not run before it.
      await expect(page).toHaveTitle(/Trip to Japan/)
      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations, s.name).toEqual([])
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      // The page is released.
      await expect(page.locator('[inert]')).toHaveCount(0)
    }
  })
}

test('from lg (1440px) each sheet is a non-modal dialog: Tab reaches the dashboard', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openJapan(page, baseURL)
  for (const s of SHEETS) {
    await s.open(page)
    const sheet = page.getByRole('dialog', { name: s.name })
    await expect(sheet.getByLabel('Amount', { exact: true })).toBeFocused()
    await expect(sheet).not.toHaveAttribute('aria-modal')
    await expect(page.locator('[inert]:visible')).toHaveCount(0)
    await focusLast(sheet)
    await page.keyboard.press('Tab')
    expect(await focusIn(sheet), s.name).not.toBe('sheet')
    await sheet.getByRole('button', { name: s.close }).click()
    await expect(sheet).toBeHidden()
  }
})

// A hand-made link with both a form and an editor in it: only the form
// opens (two modal dialogs would each trap Tab). Closing it leaves the
// link's ?edit=, so the editor opens next, modal in its turn; closing that
// leaves focus on the page, never on <body>, and nothing inert.
test('below lg, ?add=expense with ?edit= opens one modal sheet at a time', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await openJapan(page, baseURL)
  await SHEETS[2].open(page)
  const editing = page.getByRole('dialog', { name: 'Edit expense' })
  await expect(editing.getByLabel('Amount', { exact: true })).toBeFocused()
  const both = `${page.url()}&add=expense`
  await page.goto(both)

  const dialogs = page.getByRole('dialog')
  const adding = page.getByRole('dialog', { name: 'Add an expense' })
  await expect(adding.getByLabel('Amount', { exact: true })).toBeFocused()
  await expect(dialogs).toHaveCount(1)
  await expect(adding).toHaveAttribute('aria-modal', 'true')
  await focusLast(adding)
  await page.keyboard.press('Tab')
  expect(await focusIn(adding)).toBe('sheet')

  await page.keyboard.press('Escape')
  await expect(adding).toBeHidden()
  await expect(editing.getByLabel('Amount', { exact: true })).toBeFocused()
  await expect(dialogs).toHaveCount(1)
  await expect(editing).toHaveAttribute('aria-modal', 'true')

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  await expect(page.locator('[inert]')).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe(
    'BODY',
  )
})

// A route change with a sheet open (Back past the group page) unmounts it
// without Escape or Close: the layout's header, which stays mounted, must
// not be left inert on the next page.
test('below lg, leaving the route with a sheet open releases the page', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const { owner } = dashboardGuests()
  await signInAs(page.context(), baseURL, owner)
  const settings = `/groups/${owner.groups.grp_japan_2024}/settings`
  await page.goto(settings)
  await page.getByRole('link', { name: /Back to Trip to Japan/ }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
  await page.locator('#add-expense-button-mobile').click()
  const sheet = page.getByRole('dialog', { name: 'Add an expense' })
  await expect(sheet).toHaveAttribute('aria-modal', 'true')
  await expect(page.locator('body > header')).toHaveAttribute('inert')

  await page.evaluate(() => history.go(-2))
  await expect(page).toHaveURL(new RegExp(`${settings}$`))
  await expect(sheet).toBeHidden()
  await expect(page.locator('[inert]')).toHaveCount(0)
  const home = page.getByRole('link', { name: 'Expense Splitter' })
  await home.focus()
  await expect(home).toBeFocused()
})
