import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsStack } from './support/auth'
import { GROUP_URL, seededGuest, signInAs } from './support/guest'

// #16: creating a group and managing it and its members, each test as a
// fresh seeded guest (these write). Chromium only: one engine writes.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})
test.use({ viewport: { width: 1280, height: 900 } })

const unique = (label: string) => `${label} ${randomUUID().slice(0, 8)}`

async function asFreshGuest(page: Page, baseURL: string | undefined) {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  return guest
}

/** Creates a group through the form; returns its URL. */
async function createGroup(page: Page, name: string) {
  await page.goto('/groups/new')
  await page.getByLabel('Group name').fill(name)
  await page.getByLabel('Your name in this group').fill('Sam')
  await page.getByRole('button', { name: 'Create group' }).click()
  await expect(page).toHaveURL(GROUP_URL)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  return page.url()
}

/** `said`: the name the status uses (a restore names the stored one). */
async function addMember(page: Page, name: string, said = name) {
  const form = page.getByRole('form', { name: 'Add a member' })
  await form.getByLabel('Name').fill(name)
  await form.getByRole('button', { name: 'Add member' }).click()
  await expect(form.getByRole('status')).toContainText(said)
}

const members = (page: Page) =>
  page.getByRole('list', { name: 'Members in the group' }).getByRole('listitem')

test('create → add members → first expense', async ({ page, baseURL }) => {
  await asFreshGuest(page, baseURL)
  const name = unique('Ski weekend')
  await page.goto('/groups/new')
  // Both names are needed: the form says so and focuses the first.
  await page.getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByLabel('Group name')).toBeFocused()
  await expect(page.getByLabel('Group name')).toHaveAccessibleDescription(
    'Give the group a name.',
  )
  const url = await createGroup(page, name)

  // A new group welcomes you and points at what to do first.
  const welcome = page.getByRole('region', { name: `Welcome to ${name}` })
  await welcome
    .getByRole('link', { name: 'Add the people you share costs with' })
    .click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Group settings' }),
  ).toBeVisible()
  await addMember(page, 'Kai')
  await addMember(page, 'Robin')
  await expect(members(page)).toHaveCount(3)

  await page.getByRole('link', { name: `Back to ${name}` }).click()
  await expect(page).toHaveURL(url)
  await expect(welcome).toContainText('(done)')
  // The sidebar lists it.
  await expect(
    page
      .getByRole('navigation', { name: 'Groups' })
      .getByRole('link', { name: new RegExp(`^${name} `) }),
  ).toBeVisible()

  await page.locator('#add-expense-button').click()
  // Scoped: pages visited before stay mounted (hidden), with their fields.
  const sheet = page.getByRole('region', { name: 'Add an expense' })
  await expect(sheet.getByLabel('Amount', { exact: true })).toBeFocused()
  await sheet.getByLabel('Amount', { exact: true }).fill('30')
  await sheet.getByLabel('Description').fill('Lift passes')
  await sheet.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByText('Lift passes'),
  ).toBeVisible()
  // Kai and Robin each owe $10.00 of it.
  await expect(welcome).toBeHidden()
})

test('rename, remove at zero, re-add restores, currency, delete', async ({
  page,
  baseURL,
}) => {
  await asFreshGuest(page, baseURL)
  const name = unique('Book club')
  const url = await createGroup(page, name)
  await page.goto(`${url}/settings`)

  // No transactions yet: the currency can still change.
  const details = page.getByRole('region', { name: 'Details' })
  await details.getByLabel('Currency').selectOption('EUR')
  await details.getByRole('button', { name: 'Save details' }).click()
  await expect(details.getByRole('status')).toHaveText('Saved.')

  await addMember(page, 'Kai')
  await page.getByRole('button', { name: 'Rename Kai' }).click()
  await page.getByLabel('New name for Kai').fill('Kai Lee')
  await page.getByRole('button', { name: 'Save name' }).click()
  await expect(
    page.getByRole('button', { name: 'Rename Kai Lee' }),
  ).toBeFocused()

  // At a zero balance Kai Lee can be removed; the name stays in history.
  await page.getByRole('button', { name: 'Remove Kai Lee' }).click()
  const removed = page.getByRole('list', { name: 'Removed members' })
  await expect(removed.getByText('Kai Lee')).toBeVisible()
  // Focus follows Kai Lee to the removed list, and the change is said.
  await expect(
    removed.getByRole('button', { name: 'Restore Kai Lee' }),
  ).toBeFocused()
  await expect(
    page.getByRole('region', { name: 'Members' }).getByRole('status').first(),
  ).toHaveText(
    'Kai Lee removed. Their name stays on past expenses and payments.',
  )
  await expect(members(page)).toHaveCount(1)

  // Adding the same name (any case) restores them, with their history.
  await addMember(page, 'kai lee', 'Kai Lee')
  await expect(
    page.getByRole('form', { name: 'Add a member' }).getByRole('status'),
  ).toContainText('Kai Lee was in the group before: restored')
  await expect(members(page)).toHaveCount(2)
  await expect(members(page).getByText('Kai Lee')).toBeVisible()

  // Settled (nothing recorded): it can be deleted, after a confirm.
  await page.getByRole('button', { name: 'Delete group…' }).click()
  const dialog = page.getByRole('dialog', { name: `Delete “${name}”?` })
  await expect(dialog).toContainText(
    'This permanently removes 0 expenses and 0 payments for everyone in the group.',
  )
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Delete group' }).click()
  await expect(page).toHaveURL(GROUP_URL)
  expect(page.url()).not.toBe(url)
  await expect(
    page
      .getByRole('navigation', { name: 'Groups' })
      .getByRole('link', { name: new RegExp(`^${name} `) }),
  ).toHaveCount(0)
  await page.goto(url)
  await expect(page.getByText(/could not be found|404/i).first()).toBeVisible()
})

test('an unsettled group: currency locked, removal and delete explained', async ({
  page,
  baseURL,
}) => {
  const guest = await asFreshGuest(page, baseURL)
  await page.goto(`/groups/${guest.groups.grp_japan_2024}`)
  await page.getByRole('link', { name: 'Group settings' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Group settings' }),
  ).toBeVisible()

  const currency = page
    .getByRole('region', { name: 'Details' })
    .getByLabel('Currency')
  await expect(currency).toBeDisabled()
  await expect(currency).toHaveAccessibleDescription(
    'The group has expenses or payments, so change the currency under Change currency, below.',
  )
  // Everyone in the trip has a balance: nobody can be removed yet.
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0)
  await expect(
    page.getByText(/: settle up before removing them\.$/),
  ).toHaveCount(3)
  await expect(
    page.getByText('You own this group, so you stay in it.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete group…' })).toHaveCount(
    0,
  )
  await expect(
    page.getByText('A group can be deleted once everyone is settled up.'),
  ).toBeVisible()
})
