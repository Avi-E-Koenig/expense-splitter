import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { needsDb, needsStack } from './support/auth'
import { joinAsMember } from './support/db'
import { seededGuest, signInAs } from './support/guest'

// #14: custom categories from group settings, as a fresh seeded guest
// (these write): add one, use it on an expense, then delete it after a
// confirm that names how many expenses move to Other. Chromium only: one
// engine writes.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})
test.use({ viewport: { width: 1280, height: 900 } })

const section = (page: Page) => page.getByRole('region', { name: 'Categories' })
const own = (page: Page) =>
  page.getByRole('list', { name: 'Categories added by this group' })

async function addCategory(page: Page, name: string, icon: string) {
  const form = page.getByRole('form', { name: 'Add a category' })
  await form.getByLabel('Name').fill(name)
  // The visible label, as a pointer user picks it (the radio itself is
  // visually hidden), then the radio's state.
  await form
    .locator('label')
    .filter({ hasText: new RegExp(`^${icon}$`) })
    .click()
  await expect(
    form.getByRole('radio', { name: icon, exact: true }),
  ).toBeChecked()
  await form.getByRole('button', { name: 'Add category' }).click()
  await expect(section(page).getByRole('status')).toHaveText(`Added “${name}”.`)
  await expect(form.getByLabel('Name')).toBeFocused()
}

test('add a category, use it, delete it: its expense moves to Other', async ({
  page,
  baseURL,
}) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  const group = `/groups/${guest.groups.grp_japan_2024}`
  const name = `Taxi ${randomUUID().slice(0, 8)}`

  await page.goto(`${group}/settings`)
  await addCategory(page, name, 'Car')
  const row = own(page).getByRole('listitem').filter({ hasText: name })
  await expect(row).toContainText('No expenses')

  // The expense form offers it at once.
  await page.goto(`${group}?add=expense`)
  const description = `Airport ride ${randomUUID().slice(0, 8)}`
  await page.getByLabel('Amount', { exact: true }).fill('30')
  await page.getByLabel('Description').fill(description)
  const form = page.getByRole('dialog', { name: 'Add an expense' })
  // Category sits in the collapsed Details.
  await form.getByText(/^Details:/).click()
  await form.getByLabel('Category').selectOption({ label: name })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByText(description),
  ).toHaveCount(1)

  await page.goto(`${group}/settings`)
  await expect(row).toContainText('1 expense')
  await row.getByRole('button', { name: `Delete ${name}` }).click()
  const dialog = page.getByRole('dialog', { name: `Delete “${name}”?` })
  await expect(dialog).toHaveAccessibleDescription(
    'Its 1 expense will move to Other. This can’t be undone.',
  )
  // The safe choice has focus; Escape closes without deleting.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(row).toHaveCount(1)

  await row.getByRole('button', { name: `Delete ${name}` }).click()
  await dialog.getByRole('button', { name: 'Delete category' }).click()
  await expect(dialog).toBeHidden()
  const said = section(page).getByRole('status')
  await expect(said).toHaveText(`Deleted “${name}”. 1 expense moved to Other.`)
  await expect(said).toBeFocused()
  await expect(row).toHaveCount(0)

  // The expense is now filed under Other.
  await page.goto(`${group}?category=Other`)
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByText(description),
  ).toHaveCount(1)
})

test('a duplicate name is refused on the field', async ({ page, baseURL }) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups.grp_japan_2024}/settings`)
  const form = page.getByRole('form', { name: 'Add a category' })
  // Predefined names count, whatever their case.
  await form.getByLabel('Name').fill('other')
  await form.getByRole('button', { name: 'Add category' }).click()
  await expect(form.getByLabel('Name')).toBeFocused()
  await expect(form.getByLabel('Name')).toHaveAccessibleDescription(
    'Up to 40 characters. This group already has a category with that name.',
  )
})

test('keyboard only: add with an arrow-picked icon, then delete', async ({
  page,
  baseURL,
}) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${guest.groups.grp_japan_2024}/settings`)
  const form = page.getByRole('form', { name: 'Add a category' })
  const name = `Keys ${randomUUID().slice(0, 8)}`

  await form.getByLabel('Name').focus()
  await page.keyboard.type(name)
  // Tab enters the radio group at the checked one (Dots); arrows move.
  await page.keyboard.press('Tab')
  await expect(form.getByRole('radio', { name: 'Dots' })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(form.getByRole('radio', { name: 'House' })).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(form.getByRole('button', { name: 'Add category' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(section(page).getByRole('status')).toHaveText(`Added “${name}”.`)

  const del = own(page).getByRole('button', { name: `Delete ${name}` })
  await del.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: `Delete “${name}”?` })
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(
    dialog.getByRole('button', { name: 'Delete category' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(section(page).getByRole('status')).toHaveText(
    `Deleted “${name}”. No expenses moved.`,
  )
  await expect(section(page).getByRole('status')).toBeFocused()
})

test('a member who isn’t the owner manages categories too', async ({
  page,
  baseURL,
}) => {
  needsDb()
  const [owner, member] = await Promise.all([seededGuest(), seededGuest()])
  const group = owner.groups.grp_japan_2024!
  await joinAsMember(group, member.userId)
  await signInAs(page.context(), baseURL, member)
  await page.goto(`/groups/${group}/settings`)

  // Details and members stay the owner's: no forms for them here.
  await expect(
    page.getByText(
      'Only the group’s owner can change its details and members, or delete it. Anyone in the group can add and delete categories.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save details' })).toHaveCount(
    0,
  )
  await expect(page.getByRole('button', { name: 'Delete group…' })).toHaveCount(
    0,
  )

  const name = `Visa ${randomUUID().slice(0, 8)}`
  await addCategory(page, name, 'Ticket')
  await own(page)
    .getByRole('button', { name: `Delete ${name}` })
    .click()
  await page.getByRole('button', { name: 'Delete category' }).click()
  await expect(section(page).getByRole('status')).toHaveText(
    `Deleted “${name}”. No expenses moved.`,
  )
})
