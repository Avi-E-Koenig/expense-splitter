import AxeBuilder from '@axe-core/playwright'
import { type APIResponse, type Page, expect, test } from '@playwright/test'
import { cookieJarClient, needsStack, signedInAccount } from './support/auth'
import { seedRowsOf } from './support/db'
import {
  GROUP_URL,
  TOKEN_WAIT,
  identityOf,
  readyButton,
  startDemo,
  submit,
} from './support/guest'

// Server behaviour against the local stack: Chromium only, and each run
// creates guests. Turnstile is the real script with the always-pass keys.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const NOT_FOUND = 'This page could not be found.'
const CHANGED = /Who’s signed in here changed/

const CAPTCHA_REJECTED = /human check didn’t go through/

/** Answers the browser's next anonymous sign-up as Auth would refuse it. */
async function refuseNextSignUp(
  page: Page,
  status: number,
  code: string,
  message: string,
) {
  await page.route(
    '**/auth/v1/signup**',
    (route) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': '*',
          // Exposed, as Auth does, so supabase-js reads `code` from the body.
          'access-control-expose-headers': 'x-supabase-api-version',
          'x-supabase-api-version': '2024-01-01',
        },
        body: JSON.stringify({ code, message }),
      }),
    { times: 1 },
  )
}

/** POSTs to the guest action (the handoff), counted per page. */
function handoffRequests(page: Page) {
  const seen: string[] = []
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      r.headers()['next-action'] &&
      new URL(r.url()).pathname === '/guest'
    )
      seen.push(r.url())
  })
  return seen
}

/** Requests the page sends to Auth that sign someone in. */
function signInRequests(page: Page) {
  const seen: string[] = []
  page.on('request', (r) => {
    if (/\/auth\/v1\/(signup|token)\b/.test(r.url())) seen.push(r.url())
  })
  return seen
}

async function expectAxeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations).toEqual([])
}

test('fetching or prefetching /guest signs nobody in', async ({ request }) => {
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
})

// #167: "Try as guest" is the only click. The landing itself loads nothing
// from Cloudflare (it stays third-party free); /guest runs Turnstile and
// starts the demo with the first token.
test('one click from the landing starts one demo; back and forward start no other', async ({
  page,
  context,
}) => {
  const thirdParty: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).hostname === 'challenges.cloudflare.com')
      thirdParty.push(r.url())
  })
  const signIns = signInRequests(page)
  const handoffs = handoffRequests(page)
  await page.goto('/')
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Try as guest' }),
  ).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(thirdParty).toEqual([])

  await page
    .getByRole('main')
    .getByRole('link', { name: 'Try as guest' })
    .click()
  await expect(page).toHaveURL(GROUP_URL, TOKEN_WAIT)
  const group = page.url()
  await expect(
    page.getByRole('heading', { name: 'Trip to Japan' }),
  ).toBeVisible()
  const guest = await identityOf(context)
  expect(guest).toMatchObject({ anonymous: true })
  expect(await seedRowsOf(guest!.id)).toEqual({ groups: 5, seeds: 1 })
  expect(signIns).toHaveLength(1)
  expect(handoffs).toHaveLength(1)

  // Back to /guest: this browser's demo is offered, nothing restarts.
  await page.goBack()
  await expect(page).toHaveURL(/\/guest$/)
  await expect(
    page.getByText('Your demo is open in this browser.'),
  ).toBeVisible()
  await readyButton(page, 'Start a fresh demo')
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await page.goForward()
  await expect(page).toHaveURL(/\/guest$/)
  await readyButton(page, 'Start a fresh demo')
  await page.goForward()
  await expect(page).toHaveURL(group)
  expect(signIns).toHaveLength(1)
  expect(handoffs).toHaveLength(1)
  expect((await identityOf(context))?.id).toBe(guest!.id)
})

test('a refused first attempt waits for the button; the retry starts the demo', async ({
  page,
  context,
}) => {
  const signIns = signInRequests(page)
  const handoffs = handoffRequests(page)
  await refuseNextSignUp(page, 400, 'captcha_failed', 'captcha rejected')
  await page.goto('/guest')
  const message = page.getByText(CAPTCHA_REJECTED)
  await expect(message).toBeVisible(TOKEN_WAIT)
  await expect(message).toBeFocused()
  expect(await identityOf(context)).toBeNull()

  // The widget issues a new token; only the button uses it.
  const button = await readyButton(page, 'Start the demo')
  expect(signIns).toHaveLength(1)
  expect(handoffs).toEqual([])
  await expectAxeClean(page)
  await button.click()
  await expect(page).toHaveURL(GROUP_URL)
  expect(signIns).toHaveLength(2)
  expect(handoffs).toHaveLength(1)
  expect(await identityOf(context)).toMatchObject({ anonymous: true })
})

test('no token, no guest: a blocked check starts nothing, and Auth refuses a sign-in without one', async ({
  page,
  context,
}) => {
  const signIns = signInRequests(page)
  const handoffs = handoffRequests(page)
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.abort(),
  )
  await page.goto('/guest')
  await expect(page.getByText(/human check couldn’t load/)).toBeVisible()
  const button = page.getByRole('button', { name: 'Start the demo' })
  await expect(button).toBeDisabled()
  // Forced past the disabled button: the form refuses before any sign-in.
  await page.locator('form').evaluate((f: HTMLFormElement) => f.requestSubmit())
  await expect(page.getByText(CAPTCHA_REJECTED)).toBeFocused()
  expect(signIns).toEqual([])
  expect(handoffs).toEqual([])
  expect(await identityOf(context)).toBeNull()

  // Underneath, Auth itself: no CAPTCHA token, no anonymous user.
  const { client } = cookieJarClient()
  const { data, error } = await client.auth.signInAnonymously()
  expect(error?.code).toBe('captcha_failed')
  expect(data.session).toBeNull()
})

test('a visitor starts a demo; a refresh and a return keep it', async ({
  page,
  context,
}) => {
  const group = await startDemo(page)
  await expect(
    page.getByRole('heading', { name: 'Trip to Japan' }),
  ).toBeVisible()
  const guest = await identityOf(context)
  expect(guest).toMatchObject({ anonymous: true })
  expect(await seedRowsOf(guest!.id)).toEqual({ groups: 5, seeds: 1 })

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Trip to Japan' }),
  ).toBeVisible()
  expect((await identityOf(context))?.id).toBe(guest!.id)

  // Same browser session: continuing is the main action.
  await page.goto('/guest')
  await expect(
    page.getByText('Your demo is open in this browser.'),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Start a fresh demo' }),
  ).toHaveAccessibleDescription(/you’ll lose access to it/)
  await expectAxeClean(page)
  await page.getByRole('link', { name: 'Continue the demo' }).click()
  await expect(page).toHaveURL(group)
  expect((await identityOf(context))?.id).toBe(guest!.id)
})

/**
 * Holds the browser's next anonymous sign-up until `release` says how to
 * answer it: pass it on to Auth, or refuse it as Auth would.
 */
async function holdNextSignUp(page: Page) {
  let answer!: (how: 'continue' | 'refuse') => void
  const decided = new Promise<'continue' | 'refuse'>((r) => (answer = r))
  let reached!: () => void
  const sent = new Promise<void>((r) => (reached = r))
  await page.route(
    '**/auth/v1/signup**',
    async (route) => {
      reached()
      if ((await decided) === 'continue') return route.continue()
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'x-supabase-api-version',
          'x-supabase-api-version': '2024-01-01',
        },
        body: JSON.stringify({ code: 'captcha_failed', message: 'held' }),
      })
    },
    { times: 1 },
  )
  return { sent, release: answer }
}

/** Submits the form twice more, past the disabled button. */
async function forceDuplicateSubmits(page: Page) {
  await page.locator('form').evaluate((f: HTMLFormElement) => {
    f.requestSubmit()
    f.requestSubmit()
  })
}

for (const outcome of ['continue', 'refuse'] as const) {
  test(`submits during the automatic attempt are dropped (${outcome === 'continue' ? 'it succeeds' : 'Auth refuses it'})`, async ({
    page,
    context,
  }) => {
    // One anonymous sign-up from the browser, at most one handoff POST.
    const signUps = signInRequests(page)
    const handoffs = handoffRequests(page)
    const signUp = await holdNextSignUp(page)
    await page.goto('/guest')
    await signUp.sent
    await expect(page.getByRole('button', { name: 'Starting…' })).toBeDisabled()
    await forceDuplicateSubmits(page)
    signUp.release(outcome)

    if (outcome === 'continue') {
      await expect(page).toHaveURL(GROUP_URL)
      expect(signUps).toHaveLength(1)
      expect(handoffs).toHaveLength(1)
      const guest = await identityOf(context)
      expect(await seedRowsOf(guest!.id)).toEqual({ groups: 5, seeds: 1 })
      return
    }

    // Refused: the error takes focus, and the dropped submits don't run
    // later with the spent token. Nothing more is sent until the click.
    await expect(page.getByText(CAPTCHA_REJECTED)).toBeFocused()
    const button = await readyButton(page, 'Start the demo')
    await page.waitForTimeout(1_000)
    expect(signUps).toHaveLength(1)
    expect(handoffs).toEqual([])
    expect(await identityOf(context)).toBeNull()

    await button.click()
    await expect(page).toHaveURL(GROUP_URL)
    expect(signUps).toHaveLength(2)
    expect(handoffs).toHaveLength(1)
  })
}

test('"Start a fresh demo" leaves the old guest behind', async ({
  page,
  context,
}) => {
  const oldGroup = await startDemo(page)
  const old = await identityOf(context)
  const oldCookies = (await context.cookies()).map(({ name, value }) => ({
    name,
    value,
  }))

  await page.goto('/guest')
  const newGroup = await submit(page, 'Start a fresh demo')
  // The old session was revoked, not just replaced in this browser.
  const { client } = cookieJarClient(oldCookies)
  // Auth's answer for a refresh token whose session was logged out.
  const { error } = await client.auth.refreshSession()
  expect(error?.code).toBe('refresh_token_not_found')
  const fresh = await identityOf(context)
  expect(fresh).toMatchObject({ anonymous: true })
  expect(fresh!.id).not.toBe(old!.id)
  expect(newGroup).not.toBe(oldGroup)

  await page.goto(oldGroup)
  await expect(page.getByText(NOT_FOUND)).toBeVisible()
})

for (const [why, status, code, message] of [
  [
    'the CAPTCHA is rejected',
    400,
    'captcha_failed',
    /human check didn’t go through/,
  ],
  [
    'the sign-in limit is hit',
    429,
    'over_request_rate_limit',
    /Too many demos/,
  ],
] as const) {
  test(`a fresh demo that fails because ${why} keeps the current guest`, async ({
    page,
    context,
  }) => {
    const group = await startDemo(page)
    const guest = await identityOf(context)

    // Auth's answer to the browser's sign-in, as it would send it.
    await refuseNextSignUp(page, status, code, why)
    await page.goto('/guest')
    await (await readyButton(page, 'Start a fresh demo')).click()
    await expect(page.getByText(message)).toBeFocused()
    expect((await identityOf(context))?.id).toBe(guest!.id)
    await page.goto(group)
    await expect(
      page.getByRole('heading', { name: 'Trip to Japan' }),
    ).toBeVisible()
  })
}

test('a new browser session gets a fresh demo; the old one is unreadable', async ({
  browser,
  baseURL,
}) => {
  const first = await browser.newContext({ baseURL })
  const page1 = await first.newPage()
  const oldGroup = await startDemo(page1)
  const old = await identityOf(first)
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

  const fresh = await identityOf(second)
  expect(fresh).toMatchObject({ anonymous: true })
  expect(fresh!.id).not.toBe(old!.id)
  await page.goto(oldGroup)
  await expect(page.getByText(NOT_FOUND)).toBeVisible()
  await second.close()
})

test('a stale tab can’t replace the guest another tab started', async ({
  context,
}) => {
  const tabA = await context.newPage()
  await startDemo(tabA)
  await tabA.goto('/guest')
  await readyButton(tabA, 'Start a fresh demo')

  // Tab B replaces the guest tab A is still showing.
  const tabB = await context.newPage()
  await tabB.goto('/guest')
  // A new tab has no sessionStorage marker: it offers "a new demo".
  await submit(tabB, 'Start a new demo')
  const current = await identityOf(context)

  await (await readyButton(tabA, 'Start a fresh demo')).click()
  await expect(tabA.getByText(CHANGED)).toBeVisible()
  expect((await identityOf(context))?.id).toBe(current!.id)
})

test('a stale guest form can’t replace an account signed in since', async ({
  page,
  context,
  baseURL,
}) => {
  await startDemo(page)
  await page.goto('/guest')
  const button = await readyButton(page, 'Start a fresh demo')

  // Another tab signs in with an account: the cookies change under this page.
  const account = await signedInAccount('guest-stale')
  await context.clearCookies()
  await context.addCookies(
    account.cookies.map((c) => ({ ...c, url: baseURL! })),
  )

  await button.click()
  await expect(page.getByText(CHANGED)).toBeVisible()
  expect(await identityOf(context)).toMatchObject({
    anonymous: false,
    email: account.email,
  })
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
  expect(await identityOf(context)).toMatchObject({ email: account.email })
})

// WCAG 1.4.10 reflow (320 CSS px) and 1.4.4 text resize (200%), in both
// themes, for the visitor and the guest states: nothing scrolls sideways
// and axe passes (contrast per theme).
for (const colorScheme of ['light', 'dark'] as const) {
  test(`320 px wide with 200% text, ${colorScheme}: no sideways scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.emulateMedia({ colorScheme })
    const check = async (state: string, button: string) => {
      // A visitor's demo would start by itself: refuse that attempt, so the
      // page stays, with its error message in the measurement too.
      if (state === 'visitor')
        await refuseNextSignUp(page, 400, 'captcha_failed', 'held')
      await page.goto('/guest')
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
      // Measure with the CAPTCHA widget in: its token enables the button.
      await readyButton(page, button)
      const overflow = await page.evaluate(() => {
        const root = document.documentElement
        const wide = [...document.querySelectorAll('body *')]
          .filter(
            (el) => el.getBoundingClientRect().right > root.clientWidth + 1,
          )
          .map((el) => el.tagName + (el.id ? `#${el.id}` : ''))
        return { scroll: root.scrollWidth - root.clientWidth, wide }
      })
      expect(overflow, state).toEqual({ scroll: 0, wide: [] })
      await expectAxeClean(page)
    }
    await check('visitor', 'Start the demo')
    await expect(page.getByText(CAPTCHA_REJECTED)).toBeVisible()
    await submit(page, 'Start the demo')
    await check('guest', 'Start a fresh demo')
  })
}

// #64: /guest creates anonymous sessions, so crawlers must not index it.
test('/guest asks crawlers not to index it', async ({ page }) => {
  await page.goto('/guest')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex, nofollow',
  )
})
