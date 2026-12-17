import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import {
  cookieJarClient,
  needsStack,
  signedInAccount,
  uniqueEmail,
} from './support/auth'
import { expectNoOverflow } from './support/layout'
import { createdGroup, valid } from '../test/body'

// #19: the members manager's email controls, for accessibility. Each test
// is an owner with an account (guests get no email field), with one
// member to invite and one already invited. Chromium only (the config
// ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeEach(needsStack)

async function expectNoAxeViolations(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations, state).toEqual([])
}

/** An owner's group with Kai (no email) and Mia (invite pending). */
async function ownerWithInvites(page: Page, baseURL: string | undefined) {
  const owner = await signedInAccount('a11y-owner')
  await page
    .context()
    .addCookies(owner.cookies.map((c) => ({ ...c, url: baseURL! })))
  const { client } = cookieJarClient(owner.cookies)
  const name = `Axe email ${randomUUID().slice(0, 6)}`
  const group = await client.rpc('create_group', {
    p_request_id: randomUUID(),
    p_name: name,
    p_description: null,
    p_currency: 'USD',
    p_owner_name: 'Olivia',
    p_avatar_color: '#6366F1',
  })
  expect(group.error).toBeNull()
  const groupId = valid('create_group', group.data, createdGroup).group_id
  for (const [member, email] of [
    ['Kai', null],
    ['Mia', uniqueEmail('a11y-mia')],
  ] as const) {
    const added = await client.rpc('add_member', {
      p_group_id: groupId,
      p_request_id: randomUUID(),
      p_name: member,
      p_avatar_color: '#14B8A6',
      p_email: email,
    })
    expect(added.error).toBeNull()
  }
  await page.goto(`/groups/${groupId}/settings`)
  // Wait for the streamed title before axe (#118).
  await expect(page).toHaveTitle(`Settings: ${name} · Expense Splitter`)
  return groupId
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [375, 768, 1280]) {
    test(`members by email: no axe violations (${scheme}, ${width}px)`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await ownerWithInvites(page, baseURL)
      await expect(page.getByText('Invite pending')).toBeVisible()
      await expectNoAxeViolations(page, 'settings: invite pending')

      // The add form's email field, with its error.
      const form = page.getByRole('form', { name: 'Add a member' })
      await form.getByLabel('Name').fill('Lee')
      await form.getByLabel('Email (optional)').fill('lee@')
      await form.getByRole('button', { name: 'Add member' }).click()
      await expect(form.getByLabel('Email (optional)')).toHaveAttribute(
        'aria-invalid',
        'true',
      )
      await expectNoAxeViolations(page, 'add: email error')

      // A row's email form, with its error.
      await page.getByRole('button', { name: 'Add email for Kai' }).click()
      await page.getByLabel('Email for Kai').fill('kai')
      await page.getByRole('button', { name: 'Save email' }).click()
      await expect(page.getByLabel('Email for Kai')).toHaveAttribute(
        'aria-invalid',
        'true',
      )
      await expectNoAxeViolations(page, 'row: email error')
    })
  }
}

test('keyboard only: invite, then cancel it', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await ownerWithInvites(page, baseURL)
  const add = page.getByRole('button', { name: 'Add email for Kai' })
  await add.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Email for Kai')).toBeFocused()
  await page.keyboard.type(uniqueEmail('kb-kai'))
  await page.keyboard.press('Enter')
  const status = page
    .getByRole('region', { name: 'Members' })
    .getByRole('status')
    .first()
  await expect(status).toHaveText(
    'Invite pending for Kai: they join when they sign in with that email.',
  )
  await expect(
    page.getByRole('button', { name: 'Change email for Kai' }),
  ).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('button', { name: 'Cancel invite for Kai' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(status).toHaveText('Invite for Kai cancelled.')
  await expect(
    page.getByRole('button', { name: 'Add email for Kai' }),
  ).toBeFocused()

  // Escape closes the form, focus back on its button.
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Email for Kai')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('button', { name: 'Add email for Kai' }),
  ).toBeFocused()
})

test('reflows at 320px with the email forms open', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await ownerWithInvites(page, baseURL)
  await expectNoOverflow(page, 'settings')
  await page.getByRole('button', { name: 'Change email for Mia' }).click()
  await page.getByLabel('Email for Mia').fill('mia')
  await page.getByRole('button', { name: 'Save email' }).click()
  await expect(page.getByLabel('Email for Mia')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await expectNoOverflow(page, 'row form with error')
})
