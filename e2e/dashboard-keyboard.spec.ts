import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { dashboardGuests, signInAs } from './support/guest'

// #22 (spec 126): the group page's main flows by keyboard alone, in
// Chromium, Firefox and WebKit. The other dashboard write specs run in
// Chromium only; this one writes too, so each engine has its own guest
// (dashboard.setup.ts: keyboard[0..2]). CI's stack jobs run Chromium only;
// docs/acceptance.md records the local run in all three engines.

test.beforeEach(needsStack)

const ENGINES = ['chromium', 'firefox', 'webkit']

/** Tab until `target` has focus; fails after `max` presses. */
async function tabTo(page: Page, target: Locator, max = 80) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

const notice = (page: Page, text: string) =>
  page.locator('p:not(.sr-only)').getByText(text, { exact: false })

test('keyboard only: skip link, add an expense, a confirm dialog, settle up', async ({
  page,
  baseURL,
  browserName,
}) => {
  const guest = dashboardGuests().keyboard[ENGINES.indexOf(browserName)]!
  await signInAs(page.context(), baseURL, guest)
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(`/groups/${guest.groups.grp_japan_2024}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
  const card = page.getByRole('region', { name: 'Your balance' })
  await expect(card).toContainText('+$216.46')

  // The skip link is the first stop and moves focus to the content.
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('link', { name: 'Skip to content' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#content')).toBeFocused()

  // Add an expense: open, Esc closes and restores focus, then a save.
  const add = page.locator('#add-expense-button-mobile')
  await tabTo(page, add)
  await page.keyboard.press('Enter')
  const amount = page.getByLabel('Amount', { exact: true })
  await expect(amount).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('region', { name: 'Add an expense' }),
  ).toBeHidden()
  await expect(add).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(amount).toBeFocused()
  await page.keyboard.type('40')
  await tabTo(page, page.getByLabel('Description'), 10)
  const description = `Keys ${randomUUID().slice(0, 8)}`
  await page.keyboard.type(description)
  await page.keyboard.press('Enter')
  await expect(notice(page, `Saved ${description}, $40.00.`)).toBeVisible()
  await expect(add).toBeFocused()
  await expect(card).toContainText('+$246.46')

  // A confirm dialog: opened from a row, focus starts on Cancel and stays
  // in the dialog, Esc closes it and nothing is deleted.
  const row = page.locator('summary', { hasText: description })
  await tabTo(page, row, 120)
  await page.keyboard.press('Enter')
  const del = page.getByRole('button', { name: `Delete ${description}` })
  await tabTo(page, del, 20)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Delete this expense?' })
  const cancel = dialog.getByRole('button', { name: 'Cancel' })
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(
    dialog.getByRole('button', { name: 'Delete expense' }),
  ).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(del).toBeFocused()
  await expect(row).toHaveCount(1)

  // Settle up from a member's row: Enter opens, the amount is focused,
  // Enter records, focus returns to the row's button.
  const shortcut = page
    .getByRole('region', { name: 'Member balances' })
    .getByRole('button', { name: / paid you$/ })
    .first()
  const debtor = (await shortcut.textContent())!.replace(/ paid you$/, '')
  await tabTo(page, shortcut, 120)
  await page.keyboard.press('Enter')
  await expect(amount).toBeFocused()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('10')
  await page.keyboard.press('Enter')
  await expect(
    notice(page, `Settlement recorded: ${debtor} paid you $10.00.`),
  ).toBeVisible()
  await expect(card).toContainText('+$236.46')
  await expect(shortcut).toBeFocused()
})
