import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { type Page, expect, test } from '@playwright/test'
import { actingAs, hasDeletionRpc, sql } from './support/account'
import { needsDb, needsStack, signedInAccount } from './support/auth'
import { parseCsvStrict } from './support/csv'
import { expectNoOverflow } from './support/layout'

// #28 follow-up: a member deletes their account through the real flow,
// then the owner sees their name, marked "(deleted account)", on every
// surface that names them. The mark is words, so it is in the accessible
// name too. Chromium only: it creates and deletes accounts.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)
test.beforeEach(needsDb)

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const BLAKE = 'Blake (deleted account)'

async function expectAccessible(page: Page, state: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      const { violations } = await new AxeBuilder({ page })
        .withTags(WCAG)
        .analyze()
      expect(violations, `${state}, ${colorScheme}, ${width}px`).toEqual([])
      await expectNoOverflow(page, `${state}, ${colorScheme}, ${width}px`)
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1280, height: 900 })
}

test('the owner sees a deleted member marked in past activity', async ({
  browser,
  baseURL,
}) => {
  test.skip(!(await hasDeletionRpc()), 'needs the #28 migration')
  test.setTimeout(120_000)
  const a = await signedInAccount('dam-owner')
  const b = await signedInAccount('dam-gone')
  const asA = actingAs(a.cookies)
  const asB = actingAs(b.cookies)
  const g = await asA.createGroup('Ski lodge', 'Avery')
  const blake = await asA.addMember(g.groupId, 'Blake')
  await sql('update public.members set user_id = $2 where id = $1', [
    blake,
    asB.userId,
  ])
  // Blake paid $10 for both; Avery paid $2 back: Avery owes $3.
  await asA.addExpense(g.groupId, blake, [g.ownerMemberId, blake])
  await asA.addSettlement(g.groupId, g.ownerMemberId, blake, '200')

  // Blake deletes their account through the real flow.
  const gone = await browser.newContext()
  await gone.addCookies(b.cookies.map((c) => ({ ...c, url: baseURL! })))
  const goner = await gone.newPage()
  await goner.goto('/settings/delete-account')
  await goner.getByLabel('Type DELETE to confirm').fill('DELETE')
  await goner.getByRole('button', { name: 'Delete my account' }).click()
  await expect(goner).toHaveURL(/\/account-deleted$/)
  await gone.close()

  const owner = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  })
  await owner.addCookies(a.cookies.map((c) => ({ ...c, url: baseURL! })))
  const page = await owner.newPage()
  const path = `/groups/${g.groupId}`
  await page.goto(path)

  // Header: the member list read out with the count.
  await expect(page.getByRole('main')).toContainText(
    `2 members: Avery, ${BLAKE}`,
  )

  // Activity: the payer, the shares, and the settlement.
  const activity = page.getByRole('region', { name: 'Activity' })
  const expense = activity.getByRole('group').filter({ hasText: 'Dinner' })
  await expect(expense).toContainText(`paid by ${BLAKE}`)
  await expense.getByText('Dinner').click()
  await expect(
    expense.getByRole('list', { name: 'Shares' }).getByRole('listitem'),
  ).toContainText(['Avery (you)', BLAKE])
  await expect(activity).toContainText(`Avery (you) paid ${BLAKE}`)

  // Balances and the settle-up suggestion.
  const balances = page.getByRole('region', { name: 'Member balances' })
  await expect(
    balances.getByRole('listitem').filter({ hasText: BLAKE }),
  ).toContainText('is owed+$3.00')
  await expect(
    page.getByRole('region', { name: 'Suggested settlements' }),
  ).toContainText(`Avery (you) pays ${BLAKE}`)

  // Filters and the paid-vs-share chart.
  await expect(
    page.getByLabel('Member', { exact: true }).getByRole('option', {
      name: BLAKE,
    }),
  ).toBeAttached()
  await expect(
    page
      .getByRole('group', { name: 'Paid and share per member' })
      .getByRole('img', { name: `${BLAKE}, Paid $10.00` }),
  ).toBeAttached()

  await expectAccessible(page, 'group page')

  // CSV: the stored name, with the mark appended.
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    activity.getByRole('link', { name: /^Download CSV/ }).click(),
  ])
  const rows = parseCsvStrict(
    (await readFile((await file.path())!)).toString('utf8').slice(1),
  )
  expect(rows[0].slice(5)).toEqual(['Paid by', 'Split type', 'Avery', BLAKE])
  expect(rows[1][5]).toBe(BLAKE)

  // Still a name-only member: choosable in a new expense, marked.
  await page.getByRole('button', { name: 'Add expense' }).first().click()
  await page.getByText(/^Details:/).click()
  const paidBy = page.getByRole('group', { name: 'Paid by' })
  await expect(paidBy.getByRole('radio', { name: BLAKE })).toBeAttached()
  await expectAccessible(page, 'add expense open')
  await page.keyboard.press('Escape')

  // The members manager in the group's settings.
  await page.goto(`${path}/settings`)
  const members = page.getByRole('list', { name: 'Members in the group' })
  await expect(
    members.getByRole('listitem').filter({ hasText: BLAKE }),
  ).toBeVisible()
  await expectAccessible(page, 'settings')
  await owner.close()
})
