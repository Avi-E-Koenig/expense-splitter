import { randomUUID } from 'node:crypto'
import { type BrowserContext, type Page, expect, test } from '@playwright/test'
import {
  cookieJarClient,
  guestSession,
  needsStack,
  signedInAccount,
} from './support/auth'
import { createdGroup, valid } from '../test/body'

// #51: a sign-in with no `next` lands on this device's last-visited group,
// while it still exists and the user is still a member; else (#130) on
// the first group, else the new-group form. An account opening "/" goes
// the same way; a guest and a visitor keep the landing page.
// Chromium only: each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

const COOKIE = 'last_group'

async function signInViaForm(page: Page, email: string, password: string) {
  await page.goto('/sign-in')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  const button = page.getByRole('button', { name: 'Sign in' })
  await expect(button).toBeEnabled({ timeout: 15_000 })
  await button.click()
}

async function signOut(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Account' })
  await nav.getByRole('button', { name: 'Sign out' }).click()
  await expect(nav.getByRole('link', { name: 'Sign in' })).toBeVisible()
}

/** A confirmed account that owns one group. */
async function accountWithGroup(tag: string) {
  const account = await signedInAccount(tag)
  const { client } = cookieJarClient(account.cookies)
  const { data, error } = await client.rpc('create_group', {
    p_request_id: randomUUID(),
    p_name: `Landing ${tag}`,
    p_description: null,
    p_currency: 'USD',
    p_owner_name: 'Me',
    p_avatar_color: '#6366F1',
  })
  expect(error).toBeNull()
  const groupId = valid('create_group', data, createdGroup).group_id
  return { ...account, client, groupId }
}

const remembered = async (context: BrowserContext) =>
  (await context.cookies()).find((c) => c.name === COOKIE)

test('sign-in lands on the last group visited on this device', async ({
  page,
  context,
  baseURL,
}) => {
  const { email, password, groupId } = await accountWithGroup('land')
  await signInViaForm(page, email, password)
  // Nothing visited yet on this device: the first (only) group.
  await expect(page).toHaveURL(`${baseURL}/groups/${groupId}`)

  await expect
    .poll(async () => (await remembered(context))?.value)
    .toBe(groupId)
  const cookie = (await remembered(context))!
  expect(cookie.httpOnly).toBe(true)
  expect(cookie.sameSite).toBe('Lax')

  await signOut(page)
  await signInViaForm(page, email, password)
  await expect(page).toHaveURL(`${baseURL}/groups/${groupId}`)
})

test('a deleted group falls back to the new-group form', async ({
  page,
  context,
  baseURL,
}) => {
  const { email, password, client, groupId } = await accountWithGroup('gone')
  await signInViaForm(page, email, password)
  // Signed in only once the redirect lands: before that the group page
  // would send us to /sign-in.
  await expect(page).toHaveURL(`${baseURL}/groups/${groupId}`)
  await page.goto(`/groups/${groupId}`)
  await expect
    .poll(async () => (await remembered(context))?.value)
    .toBe(groupId)
  await signOut(page)

  const { error } = await client.rpc('delete_group', {
    p_group_id: groupId,
    p_request_id: randomUUID(),
    p_expected_revision: '0',
  })
  expect(error).toBeNull()

  await signInViaForm(page, email, password)
  await expect(page).toHaveURL(`${baseURL}/groups/new`)
})

test("someone who isn't a member falls back to the new-group form, on the same device", async ({
  page,
  context,
  baseURL,
}) => {
  const owner = await accountWithGroup('owner')
  await signInViaForm(page, owner.email, owner.password)
  await expect(page).toHaveURL(`${baseURL}/groups/${owner.groupId}`)
  await page.goto(`/groups/${owner.groupId}`)
  await expect
    .poll(async () => (await remembered(context))?.value)
    .toBe(owner.groupId)
  await signOut(page)

  const other = await signedInAccount('other')
  await signInViaForm(page, other.email, other.password)
  await expect(page).toHaveURL(`${baseURL}/groups/new`)
})

test('a next parameter still wins over the last group', async ({
  page,
  context,
  baseURL,
}) => {
  const { email, password, groupId } = await accountWithGroup('next')
  await signInViaForm(page, email, password)
  // Signed in only once the redirect lands: before that the group page
  // would send us to /sign-in.
  await expect(page).toHaveURL(`${baseURL}/groups/${groupId}`)
  await page.goto(`/groups/${groupId}`)
  await expect
    .poll(async () => (await remembered(context))?.value)
    .toBe(groupId)
  await signOut(page)

  await page.goto('/update-password')
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fupdate-password$/)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  const button = page.getByRole('button', { name: 'Sign in' })
  await expect(button).toBeEnabled({ timeout: 15_000 })
  await button.click()
  await expect(page).toHaveURL(`${baseURL}/update-password`)
})

// GPT round 1 on #102: Back restores a group from the client router cache
// without a server render, and it must still count as a visit.
test('going Back to a group remembers it again', async ({
  page,
  context,
  baseURL,
}) => {
  const { email, password, client, groupId: a } = await accountWithGroup('back')
  const { data, error } = await client.rpc('create_group', {
    p_request_id: randomUUID(),
    p_name: 'Landing back B',
    p_description: null,
    p_currency: 'USD',
    p_owner_name: 'Me',
    p_avatar_color: '#6366F1',
  })
  expect(error).toBeNull()
  const b = valid('create_group', data, createdGroup).group_id

  await signInViaForm(page, email, password)
  await expect(page).toHaveURL(/\/groups\/[0-9a-f-]{36}$/)
  // The landing group's own visit is recorded before A's can be.
  await expect.poll(async () => (await remembered(context))?.value).toBeTruthy()
  await page.goto(`/groups/${a}`)
  await expect.poll(async () => (await remembered(context))?.value).toBe(a)
  // Render A again with its cookie already set: the cached A tree is then
  // one a "cookie already says A" check would have rendered without
  // RememberGroup (the round 1 bug).
  await page.reload()
  await expect(page).toHaveURL(`${baseURL}/groups/${a}`)

  // A client-side navigation to B, then Back to A.
  await page
    .getByRole('navigation', { name: 'Groups' })
    .getByRole('link', { name: /Landing back B/ })
    .click()
  await expect(page).toHaveURL(`${baseURL}/groups/${b}`)
  await expect.poll(async () => (await remembered(context))?.value).toBe(b)
  await page.goBack()
  await expect(page).toHaveURL(`${baseURL}/groups/${a}`)
  await expect.poll(async () => (await remembered(context))?.value).toBe(a)

  await signOut(page)
  await signInViaForm(page, email, password)
  await expect(page).toHaveURL(`${baseURL}/groups/${a}`)
})

test.describe('"/" is the landing page only for guests and visitors (#130)', () => {
  test('an account opening "/" lands on its group', async ({
    page,
    context,
    baseURL,
  }) => {
    const { cookies, groupId } = await accountWithGroup('home')
    await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL! })))
    await page.goto('/')
    await expect(page).toHaveURL(`${baseURL}/groups/${groupId}`)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Landing home' }),
    ).toBeVisible()
  })

  test('an account with no group lands on the new-group form', async ({
    page,
    context,
    baseURL,
  }) => {
    const { cookies } = await signedInAccount('home-none')
    await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL! })))
    const res = await page.request.get('/', { maxRedirects: 0 })
    expect(res.status()).toBe(307)
    expect(new URL(res.headers()['location'], baseURL).pathname).toBe('/groups')
    expect(res.headers()['cache-control']).toMatch(/private, no-store/)
    await page.goto('/')
    await expect(page).toHaveURL(`${baseURL}/groups/new`)
  })

  test('a guest still sees the landing page', async ({
    page,
    context,
    baseURL,
  }) => {
    const guest = await guestSession()
    await context.addCookies(
      guest.cookies.map((c) => ({ ...c, url: baseURL! })),
    )
    await page.goto('/')
    await expect(page).toHaveURL(`${baseURL}/`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Save your demo' }),
    ).toBeVisible()
  })

  test('a visitor still sees the landing page', async ({ page, baseURL }) => {
    await page.goto('/')
    await expect(page).toHaveURL(`${baseURL}/`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  })
})
