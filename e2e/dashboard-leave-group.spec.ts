import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { cookieJarClient, needsStack, signedInAccount } from './support/auth'
import {
  addedMember,
  createdGroup,
  unknownValue,
  valid,
  type Check,
} from '../test/body'
import { expectNoOverflow } from './support/layout'

// #117: a linked member who isn't the owner leaves a group from its
// settings, at any balance. The row stays as a name-only member with the
// debt on it; the leaver loses access and lands on /groups. Chromium only:
// each test creates accounts.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

type Cookie = { name: string; value: string }

/**
 * An owner's group with Kai linked to a fresh account (by email, claimed
 * on Kai's first page), and an expense the owner paid that Kai owes 12.00
 * of. Returns Kai's signed-in page and the owner's RPC helper.
 */
async function linkedKai(browser: Browser, baseURL: string | undefined) {
  const owner = await signedInAccount('leave-owner')
  const kai = await signedInAccount('leave-kai')
  const { client } = cookieJarClient(owner.cookies)
  const rpc = async <T>(
    fn: string,
    args: Record<string, unknown>,
    shape: Check<T>,
  ) => {
    const { data, error } = await client.rpc(fn, args)
    expect(error, fn).toBeNull()
    return valid(fn, data, shape)
  }
  const name = `Leave ${randomUUID().slice(0, 8)}`
  const group = await rpc(
    'create_group',
    {
      p_request_id: randomUUID(),
      p_name: name,
      p_description: null,
      p_currency: 'USD',
      p_owner_name: 'Olivia',
      p_avatar_color: '#6366F1',
    },
    createdGroup,
  )
  const kaiId = (
    await rpc(
      'add_member',
      {
        p_group_id: group.group_id,
        p_request_id: randomUUID(),
        p_name: 'Kai',
        p_avatar_color: '#14B8A6',
        p_email: kai.email,
      },
      addedMember,
    )
  ).member_id
  const { data: other } = await client
    .from('categories')
    .select('id')
    .is('group_id', null)
    .eq('name', 'Other')
    .single()
  const spend = (amount: string) =>
    rpc(
      'save_expense',
      {
        p_group_id: group.group_id,
        p_request_id: randomUUID(),
        p_amount_minor: amount,
        p_currency: 'USD',
        p_payer_member_id: group.member_id,
        p_participant_ids: [kaiId],
        p_occurred_on: '2026-12-01',
        p_category_id: other!.id,
        p_description: `Owed ${amount}`,
      },
      unknownValue,
    )
  await spend('1200')

  const context = await browser.newContext()
  await context.addCookies(
    (kai.cookies as Cookie[]).map((c) => ({ ...c, url: baseURL! })),
  )
  const page = await context.newPage()
  const settings = `/groups/${group.group_id}/settings`
  await page.goto(settings)
  await expect(page).toHaveTitle(`Settings: ${name} · Expense Splitter`)
  return {
    page,
    context,
    name,
    groupId: group.group_id,
    settings,
    owner,
    spend,
  }
}

const leaveButton = (page: Page) =>
  page.getByRole('button', { name: 'Leave group…' })

test('a member who owes leaves; the debt stays on the name-only row', async ({
  page,
  browser,
  baseURL,
}) => {
  const kai = await linkedKai(browser, baseURL)
  const them = kai.page

  await leaveButton(them).click()
  const dialog = them.getByRole('dialog', { name: `Leave “${kai.name}”?` })
  await expect(dialog).toHaveAccessibleDescription(
    'You owe $12.00 in this group. Leaving doesn’t settle it: the balance stays on your name, and the others still see it. Your name stays on past expenses and payments so the balances still add up. Only the owner can add you back.',
  )
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  // Escape closes it, and nothing changes.
  await them.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await leaveButton(them).click()
  await dialog.getByRole('button', { name: 'Leave group' }).click()
  // /groups sends them on: with no group of their own, to New group.
  await expect(them).toHaveURL(`${baseURL}/groups/new`)
  await expect(
    them
      .getByRole('navigation', { name: 'Groups' })
      .getByRole('link', { name: new RegExp(`^${kai.name} `) }),
  ).toHaveCount(0)
  await them.goto(`/groups/${kai.groupId}`)
  await expect(them.getByText(/could not be found|404/i).first()).toBeVisible()
  await kai.context.close()

  // The owner still sees Kai, unlinked, still owing.
  await page
    .context()
    .addCookies(
      (kai.owner.cookies as Cookie[]).map((c) => ({ ...c, url: baseURL! })),
    )
  await page.goto(kai.settings)
  const row = page
    .getByRole('list', { name: 'Members in the group' })
    .getByRole('listitem')
    .filter({ hasText: 'Kai' })
  await expect(row).toContainText('$12.00')
  await expect(
    row.getByRole('button', { name: 'Add email for Kai' }),
  ).toBeVisible()
})

test('the owner is offered no way to leave', async ({ page, baseURL }) => {
  const owner = await signedInAccount('leave-solo')
  await page
    .context()
    .addCookies(owner.cookies.map((c) => ({ ...c, url: baseURL! })))
  const { client } = cookieJarClient(owner.cookies)
  const { data, error } = await client.rpc('create_group', {
    p_request_id: randomUUID(),
    p_name: 'Mine',
    p_description: null,
    p_currency: 'USD',
    p_owner_name: 'Olivia',
    p_avatar_color: '#6366F1',
  })
  expect(error).toBeNull()
  const { group_id } = valid('create_group', data, createdGroup)
  await page.goto(`/groups/${group_id}/settings`)
  await expect(
    page.getByRole('heading', { name: 'Group settings' }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Leave group' })).toHaveCount(
    0,
  )
  await expect(leaveButton(page)).toHaveCount(0)
})

test('a change while the confirm is open: refused, then the new balance', async ({
  browser,
  baseURL,
}) => {
  const kai = await linkedKai(browser, baseURL)
  const them = kai.page
  await leaveButton(them).click()
  const dialog = them.getByRole('dialog')
  await expect(dialog).toContainText('You owe $12.00')
  await kai.spend('800')
  await dialog.getByRole('button', { name: 'Leave group' }).click()
  const notice = them.getByText(
    'The group changed since you opened the confirmation. Check the latest, then leave again if it’s still what you want.',
  )
  await expect(notice).toBeFocused()
  await expect(dialog).toBeHidden()
  await expect(them).toHaveURL(`${baseURL}${kai.settings}`)

  await leaveButton(them).click()
  await expect(dialog).toContainText('You owe $20.00')
  await kai.context.close()
})

for (const scheme of ['light', 'dark'] as const) {
  test(`axe and 320 px, ${scheme}: the section and its confirm`, async ({
    browser,
    baseURL,
  }) => {
    const kai = await linkedKai(browser, baseURL)
    const them = kai.page
    await them.emulateMedia({ colorScheme: scheme })
    await them.setViewportSize({ width: 320, height: 640 })
    await leaveButton(them).scrollIntoViewIfNeeded()
    const section = await new AxeBuilder({ page: them })
      .withTags(TAGS)
      .analyze()
    expect(section.violations, 'section').toEqual([])
    await expectNoOverflow(them, 'section')
    await leaveButton(them).click()
    await expect(them.getByRole('dialog')).toBeVisible()
    const confirm = await new AxeBuilder({ page: them })
      .withTags(TAGS)
      .analyze()
    expect(confirm.violations, 'confirm').toEqual([])
    await expectNoOverflow(them, 'confirm')
    await kai.context.close()
  })
}
