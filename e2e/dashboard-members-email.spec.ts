import { randomUUID } from 'node:crypto'
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import {
  appEmailLink,
  cookieJarClient,
  needsStack,
  randomPassword,
  signedInAccount,
  uniqueEmail,
} from './support/auth'
import { GROUP_URL, seededGuest, signInAs } from './support/guest'
import { createdGroup, valid } from '../test/body'

// #19: members by email (docs/members-email.md). An owner gives a member
// an email; whoever signs in with it, verified, is linked on their next
// /groups request (D1), with no email sent (D2) and the address never
// shown back (D3). Chromium only: each test creates accounts.

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'writes: one engine only')
})
test.use({ viewport: { width: 1280, height: 900 } })

type Cookie = { name: string; value: string }

const unique = (label: string) => `${label} ${randomUUID().slice(0, 8)}`

async function signIn(
  context: BrowserContext,
  baseURL: string | undefined,
  cookies: Cookie[],
) {
  await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL! })))
}

/** A browser context signed in as a fresh confirmed account. */
async function accountContext(
  browser: Browser,
  baseURL: string | undefined,
  tag: string,
) {
  const account = await signedInAccount(tag)
  const context = await browser.newContext()
  await signIn(context, baseURL, account.cookies)
  return { ...account, context, page: await context.newPage() }
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Groups' })
const rowOf = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Members in the group' })
    .getByRole('listitem')
    .filter({ hasText: name })

/** A group made through the RPCs as `cookies`' user: its id. */
async function groupViaRpc(cookies: Cookie[], name: string) {
  const { client } = cookieJarClient(cookies)
  const { data, error } = await client.rpc('create_group', {
    p_request_id: randomUUID(),
    p_name: name,
    p_description: null,
    p_currency: 'USD',
    p_owner_name: 'Olivia',
    p_avatar_color: '#6366F1',
  })
  expect(error).toBeNull()
  return { client, groupId: valid('create_group', data, createdGroup).group_id }
}

test('owner adds an email; the invitee signs up and joins', async ({
  page,
  browser,
  baseURL,
}) => {
  const owner = await signedInAccount('owner')
  await signIn(page.context(), baseURL, owner.cookies)
  const name = unique('Lisbon trip')
  await page.goto('/groups/new')
  await page.getByLabel('Group name').fill(name)
  await page.getByLabel('Your name in this group').fill('Olivia')
  await page.getByRole('button', { name: 'Create group' }).click()
  await expect(page).toHaveURL(GROUP_URL)
  const url = page.url()
  await page.goto(`${url}/settings`)

  // Add Sam with an email; the page never shows it back.
  const invitee = uniqueEmail('invitee')
  const form = page.getByRole('form', { name: 'Add a member' })
  await form.getByLabel('Name').fill('Sam')
  await form.getByLabel('Email (optional)').fill(invitee.toUpperCase())
  await form.getByRole('button', { name: 'Add member' }).click()
  await expect(form.getByRole('status')).toHaveText(
    'Sam added. Invite pending: they join when they sign in with that email.',
  )
  await expect(form.getByLabel('Email (optional)')).toHaveValue('')
  await expect(rowOf(page, 'Sam').getByText('Invite pending')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Change email for Sam' }),
  ).toBeVisible()
  expect((await page.content()).toLowerCase()).not.toContain(invitee)

  // A second browser signs up with that address and confirms by email.
  const other = await browser.newContext()
  const them = await other.newPage()
  await them.goto('/sign-up')
  await them.getByLabel('Email').fill(invitee)
  await them.getByLabel('Password').fill(randomPassword())
  const create = them.getByRole('button', { name: 'Create account' })
  await expect(create).toBeEnabled({ timeout: 15_000 })
  await create.click()
  await expect(them.getByText(/Check your inbox/)).toBeVisible()
  await them.goto(await appEmailLink(invitee, 'signup'))
  await them.getByRole('button', { name: 'Confirm and sign in' }).click()
  // "/" sends an account on to its groups (#130); with none of their own
  // yet, the new-group form. That page links them: the group is in their
  // sidebar, and they're told once.
  await expect(them).toHaveURL(`${baseURL}/groups/new`)
  await expect(nav(them).getByRole('status')).toHaveText(
    `You were added to ${name}.`,
  )
  await nav(them)
    .getByRole('link', { name: new RegExp(`^${name} `) })
    .click()
  await expect(them).toHaveURL(url)
  await expect(them.getByRole('heading', { level: 1, name })).toBeVisible()

  // They add an expense, as Sam.
  await them.locator('#add-expense-button').click()
  const sheet = them.getByRole('dialog', { name: 'Add an expense' })
  await expect(sheet.getByLabel('Amount', { exact: true })).toBeFocused()
  await sheet.getByLabel('Amount', { exact: true }).fill('24')
  await sheet.getByLabel('Description').fill('Pastéis de nata')
  await sheet.getByRole('button', { name: 'Save expense' }).click()
  await expect(
    them.getByRole('region', { name: 'Activity' }).getByText('Pastéis de nata'),
  ).toBeVisible()
  // The notice was for that one request: a fresh load doesn't repeat it.
  await them.reload()
  await expect(nav(them).getByRole('status')).toBeEmpty()
  await other.close()

  // The owner sees it, and Sam now has an account: no email actions.
  await page.goto(url)
  await expect(
    page.getByRole('region', { name: 'Activity' }).getByText('Pastéis de nata'),
  ).toBeVisible()
  await page.goto(`${url}/settings`)
  await expect(rowOf(page, 'Sam')).toBeVisible()
  await expect(rowOf(page, 'Sam').getByText('Invite pending')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /email for Sam/ })).toHaveCount(
    0,
  )
})

test('an invited user’s first request can be the group page', async ({
  browser,
  baseURL,
}) => {
  const owner = await signedInAccount('owner')
  const invitee = await accountContext(browser, baseURL, 'direct')
  const name = unique('Flat share')
  const { client, groupId } = await groupViaRpc(owner.cookies, name)
  const added = await client.rpc('add_member', {
    p_group_id: groupId,
    p_request_id: randomUUID(),
    p_name: 'Kai',
    p_avatar_color: '#14B8A6',
    p_email: invitee.email,
  })
  expect(added.error).toBeNull()

  // Straight to the group: it renders (no 404), and the sidebar has it.
  const response = await invitee.page.goto(`/groups/${groupId}`)
  expect(response?.status()).toBe(200)
  await expect(
    invitee.page.getByRole('heading', { level: 1, name }),
  ).toBeVisible()
  await expect(
    nav(invitee.page).getByRole('link', { name: new RegExp(`^${name} `) }),
  ).toBeVisible()
  await expect(nav(invitee.page).getByRole('status')).toHaveText(
    `You were added to ${name}.`,
  )
  await invitee.context.close()
})

test('an invited user’s first request can be the group’s settings', async ({
  browser,
  baseURL,
}) => {
  const owner = await signedInAccount('owner')
  const invitee = await accountContext(browser, baseURL, 'settings')
  const name = unique('Allotment')
  const { client, groupId } = await groupViaRpc(owner.cookies, name)
  const custom = unique('Seeds')
  const category = await client.rpc('create_category', {
    p_group_id: groupId,
    p_request_id: randomUUID(),
    p_name: custom,
    p_icon: 'car',
  })
  expect(category.error).toBeNull()
  const added = await client.rpc('add_member', {
    p_group_id: groupId,
    p_request_id: randomUUID(),
    p_name: 'Robin',
    p_avatar_color: '#14B8A6',
    p_email: invitee.email,
  })
  expect(added.error).toBeNull()

  const response = await invitee.page.goto(`/groups/${groupId}/settings`)
  expect(response?.status()).toBe(200)
  await expect(
    invitee.page.getByRole('heading', { level: 1, name: 'Group settings' }),
  ).toBeVisible()
  // Every category, the group's own included.
  await expect(
    invitee.page
      .getByRole('list', { name: 'Categories added by this group' })
      .getByText(custom),
  ).toBeVisible()
  await expect(
    invitee.page
      .getByRole('list', { name: 'Built-in categories' })
      .getByRole('listitem'),
  ).toHaveCount(9)
  // Not the owner: the members are read-only, with no email anywhere.
  await expect(invitee.page.getByText('Robin (you)')).toBeVisible()
  await expect(invitee.page.getByLabel('Email (optional)')).toHaveCount(0)
  await invitee.context.close()
})

test('change, then cancel an invite', async ({ page, baseURL }) => {
  const owner = await signedInAccount('owner')
  await signIn(page.context(), baseURL, owner.cookies)
  const { groupId } = await groupViaRpc(owner.cookies, unique('Choir'))
  await page.goto(`/groups/${groupId}/settings`)

  const form = page.getByRole('form', { name: 'Add a member' })
  await form.getByLabel('Name').fill('Jo')
  await form.getByRole('button', { name: 'Add member' }).click()
  await expect(form.getByRole('status')).toHaveText('Jo added.')

  // A bad address is caught before sending, on the field.
  await page.getByRole('button', { name: 'Add email for Jo' }).click()
  const field = page.getByLabel('Email for Jo')
  await expect(field).toBeFocused()
  await field.fill('jo@')
  await page.getByRole('button', { name: 'Save email' }).click()
  await expect(field).toBeFocused()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(field).toHaveAccessibleDescription(
    /Enter an email address like name@example\.com\./,
  )

  await field.fill(uniqueEmail('jo'))
  await page.getByRole('button', { name: 'Save email' }).click()
  const status = page
    .getByRole('region', { name: 'Members' })
    .getByRole('status')
    .first()
  await expect(status).toHaveText(
    'Invite pending for Jo: they join when they sign in with that email.',
  )
  await expect(rowOf(page, 'Jo').getByText('Invite pending')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Change email for Jo' }),
  ).toBeFocused()

  // Change it: the form starts empty (the address isn't readable).
  await page.getByRole('button', { name: 'Change email for Jo' }).click()
  await expect(page.getByLabel('Email for Jo')).toHaveValue('')
  await page.getByLabel('Email for Jo').fill(uniqueEmail('jo2'))
  await page.getByRole('button', { name: 'Save email' }).click()
  await expect(rowOf(page, 'Jo').getByText('Invite pending')).toBeVisible()

  await page.getByRole('button', { name: 'Cancel invite for Jo' }).click()
  await expect(status).toHaveText('Invite for Jo cancelled.')
  await expect(rowOf(page, 'Jo').getByText('Invite pending')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Add email for Jo' }),
  ).toBeFocused()
})

test('a guest owner sees no email field', async ({ page, baseURL }) => {
  const guest = await seededGuest()
  await signInAs(page.context(), baseURL, guest)
  const groupId = Object.values(guest.groups)[0]
  await page.goto(`/groups/${groupId}/settings`)
  const form = page.getByRole('form', { name: 'Add a member' })
  await expect(form.getByLabel('Name')).toBeVisible()
  await expect(form.getByLabel('Email (optional)')).toHaveCount(0)
  await expect(
    form.getByRole('link', { name: 'Sign up to add members by email' }),
  ).toHaveAttribute('href', '/sign-up')
  await expect(page.getByRole('button', { name: /^Add email/ })).toHaveCount(0)
})

test('before hydration, a native submit never puts the address in the URL', async ({
  browser,
  baseURL,
}) => {
  const owner = await signedInAccount('nojs-owner')
  const { groupId } = await groupViaRpc(owner.cookies, unique('No JS'))
  // The app's bundles never load, so React never hydrates: the form is the
  // server's HTML, as on a slow connection before hydration. (With
  // javaScriptEnabled: false the streamed settings never leave their
  // Suspense fallback, so there's no form to submit at all.) The inline
  // streaming scripts still run and reveal it.
  const context = await browser.newContext()
  await context.route('**/_next/static/chunks/**', (route) => route.abort())
  await signIn(context, baseURL, owner.cookies)
  const page = await context.newPage()
  const urls: string[] = []
  page.on('request', (r) => urls.push(r.url()))
  await page.goto(`/groups/${groupId}/settings`)
  const invitee = uniqueEmail('nojs')
  const form = page.getByRole('form', { name: 'Add a member' })
  await form.getByLabel('Name').fill('Sam')
  const email = form.getByLabel('Email (optional)')
  await email.fill(invitee)
  const posted = page.waitForRequest(
    (r) => r.isNavigationRequest() && r.url().includes('/settings'),
  )
  await email.press('Enter')
  const request = await posted
  // A POST, and neither the URL nor the native body carries it.
  expect(request.method()).toBe('POST')
  const body = request.postData() ?? ''
  expect(body).not.toContain(invitee)
  expect(body).not.toContain(encodeURIComponent(invitee))
  await page.waitForLoadState()
  for (const url of [...urls, page.url()]) {
    expect(decodeURIComponent(url)).not.toContain(invitee)
  }
  expect(new URL(page.url()).search).toBe('')
  await context.close()
})
