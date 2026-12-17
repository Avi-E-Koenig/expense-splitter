import AxeBuilder from '@axe-core/playwright'
import { type Page, expect, test } from '@playwright/test'
import {
  appEmailLink,
  needsStack,
  passwordWorks,
  randomPassword,
  signedInAccount,
  uniqueEmail,
  userOf,
} from './support/auth'

// Real flows through the UI (#17): the Turnstile test widget, Mailpit and
// the local stack. Chromium only: each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(violations).toEqual([])
}

/** Fill and submit once the CAPTCHA token is in (the button enables). */
async function submit(page: Page, name: string) {
  const button = page.getByRole('button', { name })
  await expect(button).toBeEnabled({ timeout: 15_000 })
  await button.click()
}

async function signInViaForm(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await submit(page, 'Sign in')
}

const header = (page: Page) => page.getByRole('navigation', { name: 'Account' })

test.describe('without a stack', () => {
  test('each account page passes axe, signed out', async ({ page }) => {
    for (const path of ['/sign-in', '/sign-up', '/forgot-password']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expectNoAxeViolations(page)
    }
  })

  const SUBMIT: Record<string, string> = {
    '/sign-in': 'Sign in',
    '/sign-up': 'Create account',
    '/forgot-password': 'Send reset link',
  }

  // WCAG 1.4.10 reflow (320 CSS px) and 1.4.4 text resize (200%), in both
  // themes: nothing scrolls sideways, the header wraps instead of
  // overflowing, and axe still passes (contrast per theme).
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`320 px wide with 200% text, ${colorScheme}: no sideways scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 })
      await page.emulateMedia({ colorScheme })
      for (const path of ['/sign-in', '/sign-up', '/forgot-password']) {
        await page.goto(path)
        await page.addStyleTag({
          content: 'html { font-size: 200% !important }',
        })
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        // Measure with the CAPTCHA widget in: its token enables the form's
        // own button (by name: "Continue with Google" is a submit too).
        await expect(
          page.getByRole('button', { name: SUBMIT[path], exact: true }),
        ).toBeEnabled({
          timeout: 15_000,
        })
        const overflow = await page.evaluate(() => {
          const root = document.documentElement
          const wide = [...document.querySelectorAll('body *')]
            .filter(
              (el) => el.getBoundingClientRect().right > root.clientWidth + 1,
            )
            .map((el) => el.tagName + (el.id ? `#${el.id}` : ''))
          return { scroll: root.scrollWidth - root.clientWidth, wide }
        })
        expect(overflow, path).toEqual({ scroll: 0, wide: [] })
        await expectNoAxeViolations(page)
      }
    })
  }

  test('the skip link is the first tab stop and moves focus to the content', async ({
    page,
  }) => {
    await page.goto('/sign-in')
    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await expect(skip).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('#content')).toBeFocused()
  })

  test('a link error in the URL fragment shows a message, then leaves the URL', async ({
    page,
  }) => {
    await page.goto(
      '/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    )
    await expect(
      page.getByText('That email link has expired or was already used.'),
    ).toBeVisible()
    // Supabase's own text is never shown.
    await expect(page.getByText(/Email link is invalid/)).toHaveCount(0)
    expect(new URL(page.url()).hash).toBe('')
    await expectNoAxeViolations(page)
    await page.getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByText(/That email link/)).toHaveCount(0)
  })

  test('/sign-in?error=link explains the link', async ({ page }) => {
    await page.goto('/sign-in?error=link')
    await expect(page.getByText(/That link has expired/)).toBeVisible()
  })

  test('the header offers "Sign in" and the icon is served', async ({
    page,
    request,
  }) => {
    await page.goto('/')
    await header(page).getByRole('link', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/sign-in$/)
    const icon = await request.get('/icon.svg')
    expect(icon.status()).toBe(200)
    // The SVG mark is linked (favicon.ico, #64, is linked alongside it).
    expect(
      await page
        .locator('link[rel="icon"][type="image/svg+xml"]')
        .getAttribute('href'),
    ).toMatch(/^\/icon\.svg/)
  })
})

test.describe('with the local stack', () => {
  test.beforeEach(needsStack)

  test('sign-up through the CAPTCHA, confirm by email, signed in', async ({
    page,
    context,
    baseURL,
  }) => {
    const email = uniqueEmail('ui-signup')
    await page.goto('/sign-up')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill('short')
    await submit(page, 'Create account')
    // A field error: focus moves to it, and the email is kept.
    await expect(page.getByLabel('Password')).toBeFocused()
    await expect(page.getByText('Use at least 8 characters.')).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveValue(email)

    await page.getByLabel('Password').fill(randomPassword())
    await submit(page, 'Create account')
    await expect(page.getByText(/Check your inbox/)).toBeVisible()
    await expectNoAxeViolations(page)

    await page.goto(await appEmailLink(email, 'signup'))
    await page.getByRole('button', { name: 'Confirm and sign in' }).click()
    await expect(page).toHaveURL(`${baseURL}/groups/new`)
    await expect(header(page).getByText(email)).toBeVisible()
    // Auth itself (not just the cookie) says who this is.
    expect(await userOf(await context.cookies())).toBe(email)
  })

  test('a repeat sign-up reads exactly like a new one', async ({ page }) => {
    const { email } = await signedInAccount('ui-dup')
    await page.goto('/sign-up')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(randomPassword())
    await submit(page, 'Create account')
    await expect(page.getByText(/Check your inbox/)).toBeVisible()
  })

  test('a wrong password keeps the email; an unknown email gets the same message', async ({
    page,
  }) => {
    const { email } = await signedInAccount('ui-wrong')
    await page.goto('/sign-in')
    await signInViaForm(page, email, 'not-the-password')
    const message = page.getByText(/^The email or password is wrong\./)
    await expect(message).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveValue(email)
    await expect(page.getByLabel('Password')).toHaveValue('')

    await signInViaForm(page, uniqueEmail('nobody'), 'not-the-password')
    await expect(message).toBeVisible()
  })

  test('reset by email, set a new password, sign out, sign in with it', async ({
    page,
    context,
    baseURL,
  }) => {
    const { email, password: oldPassword } = await signedInAccount('ui-reset')
    await page.goto('/forgot-password')
    await page.getByLabel('Email').fill(email)
    await submit(page, 'Send reset link')
    await expect(page.getByText(/If an account exists/)).toBeVisible()

    await page.goto(await appEmailLink(email, 'recovery'))
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page).toHaveURL(`${baseURL}/update-password`)
    // The server action's redirect is a client navigation: Next streams the
    // new page's <title> in after the URL changes, and axe would otherwise
    // see an empty one (document-title).
    await expect(page).toHaveTitle('Choose a new password · Expense Splitter')
    await expectNoAxeViolations(page)

    const password = randomPassword()
    await page.getByLabel('New password', { exact: true }).fill(password)
    await page.getByLabel('Repeat the new password').fill(password)
    await page.getByRole('button', { name: 'Save password' }).click()
    await expect(page.getByText('Your password is updated.')).toBeVisible()

    await header(page).getByRole('button', { name: 'Sign out' }).click()
    await expect(
      header(page).getByRole('link', { name: 'Sign in' }),
    ).toBeVisible()
    expect(await userOf(await context.cookies())).toBeNull()

    await page.goto('/sign-in')
    await signInViaForm(page, email, password)
    await expect(page).toHaveURL(`${baseURL}/groups/new`)
    expect(await userOf(await context.cookies())).toBe(email)
    // The old password no longer works.
    expect(await passwordWorks(email, oldPassword)).toBe(false)
  })

  test('a protected page sends you to sign in and back', async ({
    page,
    baseURL,
  }) => {
    const { email, password } = await signedInAccount('ui-protected')
    await page.goto('/update-password')
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fupdate-password$/)
    await signInViaForm(page, email, password)
    await expect(page).toHaveURL(`${baseURL}/update-password`)
  })

  test('the session survives a browser restart', async ({
    page,
    browser,
    baseURL,
  }) => {
    const { email, password } = await signedInAccount('ui-restart')
    await page.goto('/sign-in')
    await signInViaForm(page, email, password)
    await expect(header(page).getByText(email)).toBeVisible()

    // Persistent cookies (not session cookies): a new browser context with
    // the saved state is still signed in.
    const cookies = await page.context().cookies()
    const session = cookies.filter((c) => c.name.startsWith('sb-'))
    expect(session.length).toBeGreaterThan(0)
    for (const c of session) {
      expect(c.expires).toBeGreaterThan(Date.now() / 1000 + 300 * 86_400)
      expect(c.sameSite).toBe('Lax')
      expect(c.path).toBe('/')
    }
    const state = await page.context().storageState()
    const restarted = await browser.newContext({ storageState: state, baseURL })
    const again = await restarted.newPage()
    await again.goto('/')
    await expect(header(again).getByText(email)).toBeVisible()
    await restarted.close()
  })

  test('double submit is impossible: button and Enter while pending', async ({
    page,
  }) => {
    const { email, password } = await signedInAccount('ui-double')
    await page.goto('/sign-in')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(password)
    const button = page.getByRole('button', { name: 'Sign in' })
    await expect(button).toBeEnabled({ timeout: 15_000 })
    // Hold the action's response so the pending state is observable.
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route('**/sign-in', async (route) => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    const posts: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST') posts.push(r.url())
    })
    await button.click()
    await expect(
      page.getByRole('button', { name: 'Signing in…' }),
    ).toBeDisabled()
    // Enter in a field submits the form implicitly, but not while its
    // submit button is disabled.
    await page.getByLabel('Password').press('Enter')
    await page.getByLabel('Email').press('Enter')
    release()
    await expect(page).toHaveURL(/\/groups\/new$/)
    expect(posts).toHaveLength(1)
  })
})
