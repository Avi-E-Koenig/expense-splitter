import AxeBuilder from '@axe-core/playwright'
import {
  type APIResponse,
  type BrowserContext,
  type Page,
  expect,
  test,
} from '@playwright/test'
import {
  needsStack,
  readSession,
  signedInAccount,
  userOf,
} from './support/auth'

// Server behaviour against the local stack: Chromium only, and each run
// creates guests. Turnstile is the real script with the always-pass keys.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const GROUP_URL = /\/groups\/[0-9a-f-]{36}$/
const TOKEN_WAIT = { timeout: 20_000 }

const sessionCookies = async (context: BrowserContext) =>
  (await context.cookies()).filter((c) => c.name.startsWith('sb-'))
const sessionUser = async (context: BrowserContext) =>
  readSession(await context.cookies())?.session.user.id ?? null

/** Clicks a guest form's button once Turnstile has issued a token. */
async function submit(page: Page, name: string | RegExp) {
  const button = page.getByRole('button', { name })
  await expect(button).toBeEnabled(TOKEN_WAIT)
  await button.click()
  await expect(page).toHaveURL(GROUP_URL)
  return page.url()
}

test('opening or prefetching /guest signs nobody in', async ({
  page,
  context,
  request,
}) => {
  // A plain GET, and what a <Link> prefetch sends (Next answers it with a
  // redirect to an _rsc URL first). No hop may set a session cookie.
  for (const headers of <Record<string, string>[]>[
    {},
    { RSC: '1', 'Next-Router-Prefetch': '1' },
  ]) {
    let url: string | undefined = '/guest'
    for (let hop = 0; url && hop < 3; hop++) {
      const res: APIResponse = await request.get(url, {
        headers,
        maxRedirects: 0,
      })
      expect(res.status()).toBeLessThan(500)
      const sessionSet = res
        .headersArray()
        .filter(
          (h) =>
            h.name.toLowerCase() === 'set-cookie' && /(^|\s)sb-/.test(h.value),
        )
      expect(sessionSet).toEqual([])
      url = res.headers()['location']
    }
  }

  await page.goto('/guest')
  await expect(
    page.getByRole('button', { name: 'Start the demo' }),
  ).toBeEnabled(TOKEN_WAIT)
  expect(await sessionCookies(context)).toEqual([])
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations).toEqual([])
})

test('a visitor starts a demo; a refresh and a return keep it', async ({
  page,
  context,
}) => {
  await page.goto('/guest')
  const group = await submit(page, 'Start the demo')
  await expect(
    page.getByRole('heading', { name: 'Trip to Japan' }),
  ).toBeVisible()
  const uid = await sessionUser(context)
  expect(uid).toBeTruthy()

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Trip to Japan' }),
  ).toBeVisible()
  expect(await sessionUser(context)).toBe(uid)

  // Same browser session: continuing is the main action.
  await page.goto('/guest')
  await expect(
    page.getByText('Your demo is open in this browser.'),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Start a fresh demo' }),
  ).toHaveAccessibleDescription(/you’ll lose access to it/)
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations).toEqual([])
  await page.getByRole('link', { name: 'Continue the demo' }).click()
  await expect(page).toHaveURL(group)
  expect(await sessionUser(context)).toBe(uid)
})

test('"Start a fresh demo" leaves the old guest behind', async ({
  page,
  context,
}) => {
  await page.goto('/guest')
  const oldGroup = await submit(page, 'Start the demo')
  const oldUid = await sessionUser(context)

  await page.goto('/guest')
  const newGroup = await submit(page, 'Start a fresh demo')
  expect(newGroup).not.toBe(oldGroup)
  expect(await sessionUser(context)).not.toBe(oldUid)

  await page.goto(oldGroup)
  await expect(page.getByText('This page could not be found.')).toBeVisible()
})

test('a new browser session gets a fresh demo; the old one is unreadable', async ({
  browser,
  baseURL,
}) => {
  const first = await browser.newContext({ baseURL })
  const page1 = await first.newPage()
  await page1.goto('/guest')
  const oldGroup = await submit(page1, 'Start the demo')
  const oldUid = await sessionUser(first)
  // Cookies outlive the browser session; sessionStorage doesn't.
  const cookies = await first.cookies()
  await first.close()

  const second = await browser.newContext({ baseURL })
  await second.addCookies(cookies)
  const page = await second.newPage()
  await page.goto('/guest')
  await expect(
    page.getByText('This browser has a demo from an earlier visit.'),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Continue the earlier demo' }),
  ).toHaveAttribute('href', new URL(oldGroup).pathname)
  await submit(page, 'Start a new demo')

  const newUid = await sessionUser(second)
  expect(newUid).toBeTruthy()
  expect(newUid).not.toBe(oldUid)
  await page.goto(oldGroup)
  await expect(page.getByText('This page could not be found.')).toBeVisible()
  await second.close()
})

test('an account session is never replaced', async ({
  page,
  context,
  baseURL,
}) => {
  const account = await signedInAccount('guest-account')
  await context.addCookies(
    account.cookies.map((c) => ({ ...c, url: baseURL! })),
  )
  await page.goto('/guest')
  await expect(page.getByText(/You’re signed in with an account/)).toBeVisible()
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0)
  expect(await userOf(await context.cookies())).toBe(account.email)
})
