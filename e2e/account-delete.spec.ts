import AxeBuilder from '@axe-core/playwright'
import { type BrowserContext, type Page, expect, test } from '@playwright/test'
import { actingAs, ageSignIn, hasDeletionRpc, sql } from './support/account'
import {
  expiredSessionCookies,
  guestSession,
  needsDb,
  needsStack,
  passwordWorks,
  signedInAccount,
} from './support/auth'
import { expectNoOverflow } from './support/layout'

// #28 against the local stack: the fresh sign-in gate, the preview, and a
// real deletion (data, then the Auth user). Specs that need L1's RPCs
// skip until its migration is applied.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)
test.beforeEach(needsDb)

const PAGE = '/settings/delete-account'
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

type Cookie = { name: string; value: string }
async function useCookies(
  context: BrowserContext,
  baseURL: string,
  cookies: Cookie[],
) {
  await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL })))
}

async function expectAccessible(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(violations, state).toEqual([])
}

const needsRpc = async () =>
  test.skip(!(await hasDeletionRpc()), 'needs L1’s #28 migration')

test('signed out: sign-in first, then back here', async ({ page }) => {
  await page.goto(PAGE)
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings%2Fdelete-account$/)
})

test('a guest is pointed to the privacy page, with no form', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await guestSession()
  await useCookies(context, baseURL!, guest.cookies)
  await page.goto(PAGE)
  await expect(page.getByText(/guest demo/i)).toBeVisible()
  await expect(
    page.getByRole('link', { name: /how to ask us to delete it/i }),
  ).toHaveAttribute('href', '/privacy#delete')
  await expect(page.getByRole('button', { name: /delete/i })).toHaveCount(0)
})

test('Settings links here: by keyboard, accessible at 375 and 1280px', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('del-link')
  await useCookies(context, baseURL!, a.cookies)
  await page.goto('/settings')
  await expect(
    page.getByRole('button', { name: 'Save settings' }),
  ).toBeEnabled()
  const section = page.getByRole('region', { name: 'Delete account' })
  await expect(
    section.getByRole('heading', { level: 2, name: 'Delete account' }),
  ).toBeVisible()
  const link = section.getByRole('link', { name: 'Delete account' })
  await expect(link).toHaveAttribute('href', PAGE)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await expectAccessible(page, `settings, ${colorScheme}, ${width}px`)
      await expectNoOverflow(page, `settings, ${colorScheme}, ${width}px`)
    }
  }

  await link.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`))
  await expect(
    page.getByRole('heading', { level: 1, name: 'Delete your account' }),
  ).toBeVisible()
})

test('Settings points a guest to the privacy page instead', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await guestSession()
  await useCookies(context, baseURL!, guest.cookies)
  await page.goto('/settings')
  const section = page.getByRole('region', { name: 'Delete account' })
  await expect(section.getByText(/guest demo/i)).toBeVisible()
  await expect(
    section.getByRole('link', { name: /how to ask us to delete it/i }),
  ).toHaveAttribute('href', '/privacy#delete')
  await expect(
    section.getByRole('link', { name: 'Delete account' }),
  ).toHaveCount(0)
})

test('an old sign-in must sign in again; the refreshed token keeps its age', async ({
  page,
  context,
  baseURL,
}) => {
  const a = await signedInAccount('del-stale')
  await ageSignIn(a.cookies)
  // An expired access token: the proxy refreshes it, and the new token's
  // amr must still date the original sign-in.
  const { cookies } = expiredSessionCookies(a.cookies)
  await useCookies(context, baseURL!, cookies)
  await page.goto(PAGE)
  await expect(page.getByText(/sign in again first/i)).toBeVisible()
  await expect(page.getByLabel('Type DELETE to confirm')).toHaveCount(0)
  await expectAccessible(page, 'stale sign-in')

  await page.getByRole('button', { name: 'Sign in again' }).click()
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings%2Fdelete-account$/)
  await page.getByLabel('Email').fill(a.email)
  await page.getByLabel('Password').fill(a.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`))
  await expect(page.getByRole('button', { name: 'Sign in again' })).toHaveCount(
    0,
  )
  // Fresh now: the preview and form, or (before L1's migration) the
  // notice that the preview couldn't be checked.
  await expect(
    (await hasDeletionRpc())
      ? page.getByLabel('Type DELETE to confirm')
      : page.getByText(/couldn’t check what deleting/),
  ).toBeVisible()
})

test('deletes the account: one group passes on, the solo one goes', async ({
  page,
  context,
  baseURL,
}) => {
  await needsRpc()
  const a = await signedInAccount('del-owner')
  const b = await signedInAccount('del-heir')
  const asA = actingAs(a.cookies)
  const asB = actingAs(b.cookies)

  const shared = await asA.createGroup('Shared flat', 'Avery')
  const heirMember = await asA.addMember(shared.groupId, 'Blake')
  await sql('update public.members set user_id = $2 where id = $1', [
    heirMember,
    asB.userId,
  ])
  await asA.addExpense(shared.groupId, shared.ownerMemberId, [
    shared.ownerMemberId,
    heirMember,
  ])
  const solo = await asA.createGroup('Solo trip', 'Avery')
  const sam = await asA.addMember(solo.groupId, 'Sam')
  await asA.addExpense(solo.groupId, solo.ownerMemberId, [
    solo.ownerMemberId,
    sam,
  ])
  const balancesBefore = await sql(
    'select member_id, net_minor from public.group_balances where group_id = $1 order by member_id',
    [shared.groupId],
  )

  await useCookies(context, baseURL!, a.cookies)
  await page.goto(PAGE)
  const groups = page.getByRole('list').filter({ hasText: 'Shared flat' })
  await expect(groups.getByText('Ownership passes to Blake.')).toBeVisible()
  await expect(
    groups.getByText(/Deleted, with its unsettled balances/),
  ).toBeVisible()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expectAccessible(page, `preview, ${colorScheme}`)
  }
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expectNoOverflow(page, `preview at ${width}px`)
  }
  await page.emulateMedia({ colorScheme: 'light' })

  // A wrong word: refused, field focused, nothing deleted.
  const confirm = page.getByLabel('Type DELETE to confirm')
  await confirm.fill('delete')
  await page.getByRole('button', { name: 'Delete my account' }).click()
  await expect(confirm).toBeFocused()
  await expect(confirm).toHaveAccessibleDescription(/in capitals/)
  expect(await passwordWorks(a.email, a.password)).toBe(true)

  // Keyboard only from here.
  await confirm.fill('DELETE')
  await confirm.press('Enter')
  await expect(page).toHaveURL(/\/account-deleted$/)
  await expect(
    page.getByRole('heading', { name: 'Your account is deleted' }),
  ).toBeVisible()
  await expectAccessible(page, 'deleted')

  // Signed out, and the sign-in itself is gone.
  await page.goto(PAGE)
  await expect(page).toHaveURL(/\/sign-in/)
  expect(await passwordWorks(a.email, a.password)).toBe(false)

  const [group] = await sql<{ owner_id: string }>(
    'select owner_id from public.groups where id = $1',
    [shared.groupId],
  )
  expect(group.owner_id).toBe(asB.userId)
  expect(
    await sql('select 1 from public.groups where id = $1', [solo.groupId]),
  ).toEqual([])
  const [avery] = await sql<{
    user_id: string | null
    email: string | null
    display_name: string
    deleted: boolean
  }>(
    `select user_id, email, display_name, account_deleted_at is not null as deleted
       from public.members where id = $1`,
    [shared.ownerMemberId],
  )
  expect(avery).toEqual({
    user_id: null,
    email: null,
    display_name: 'Avery',
    deleted: true,
  })
  expect(
    await sql(
      'select member_id, net_minor from public.group_balances where group_id = $1 order by member_id',
      [shared.groupId],
    ),
  ).toEqual(balancesBefore)
})

test('a refused submit keeps the page; the next one deletes', async ({
  page,
  context,
  baseURL,
}) => {
  await needsRpc()
  const a = await signedInAccount('del-retry')
  await useCookies(context, baseURL!, a.cookies)
  await page.goto(PAGE)
  await expect(page.getByText('You don’t own any groups.')).toBeVisible()

  // The first submit's word is forged to a wrong one at the network: a
  // real server refusal. (A failed Auth delete is a unit test: the admin
  // API can't be made to fail here.)
  let first = true
  await page.route(`**${PAGE}`, async (route) => {
    if (route.request().method() !== 'POST' || !first) return route.fallback()
    first = false
    const response = await route.fetch({
      postData: route.request().postData()!.replace('DELETE', 'nope'),
    })
    await route.fulfill({ response })
  })
  await page.getByLabel('Type DELETE to confirm').fill('DELETE')
  await page.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page.getByText(/in capitals/)).toBeVisible()
  expect(await passwordWorks(a.email, a.password)).toBe(true)

  await page.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page).toHaveURL(/\/account-deleted$/)
  expect(await passwordWorks(a.email, a.password)).toBe(false)
})

test('a plan that changed after the page opened is confirmed again', async ({
  page,
  context,
  baseURL,
}) => {
  await needsRpc()
  const a = await signedInAccount('del-plan')
  const b = await signedInAccount('del-plan-heir')
  const asA = actingAs(a.cookies)
  const asB = actingAs(b.cookies)
  const g = await asA.createGroup('Boat club', 'Avery')
  const heir = await asA.addMember(g.groupId, 'Blake')
  await sql('update public.members set user_id = $2 where id = $1', [
    heir,
    asB.userId,
  ])
  await asA.addExpense(g.groupId, g.ownerMemberId, [g.ownerMemberId, heir])

  await useCookies(context, baseURL!, a.cookies)
  await page.goto(PAGE)
  await expect(page.getByText('Ownership passes to Blake.')).toBeVisible()
  // Blake leaves while the page is open: the transfer would become the
  // deletion of an unsettled group.
  await sql('update public.members set removed_at = now() where id = $1', [
    heir,
  ])
  await page.getByLabel('Type DELETE to confirm').fill('DELETE')
  await page.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page).toHaveURL(/\/settings\/delete-account\?changed=1$/)
  await expect(
    page.getByText(/changed since you opened this page/),
  ).toBeVisible()
  await expect(
    page.getByText(/Deleted, with its unsettled balances/),
  ).toBeVisible()
  await expect(page.getByLabel('Type DELETE to confirm')).toHaveValue('')
  expect(await passwordWorks(a.email, a.password)).toBe(true)
  await expectAccessible(page, 'plan changed')

  await page.getByLabel('Type DELETE to confirm').fill('DELETE')
  await page.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page).toHaveURL(/\/account-deleted$/)
  expect(
    await sql('select 1 from public.groups where id = $1', [g.groupId]),
  ).toEqual([])
})
