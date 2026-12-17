import { type BrowserContext, type Page, expect, test } from '@playwright/test'
import {
  DUMMY_CAPTCHA_TOKEN,
  cookieJarClient,
  emailTokenHash,
  guestSession,
  needsStack,
  randomPassword,
  signedInAccount,
  supabaseVerifyUrl,
  uniqueEmail,
  userOf,
} from './support/auth'
import { identityOf } from './support/guest'

// The email PKCE flow record (#133). Supabase's default templates link to
// its verify endpoint, which sends a PKCE flow back with a ?code=; the
// callback exchanges it with the fixed verifier cookie only when the
// es-email-flow record the starting action sealed opens over it. Our own
// templates use a token_hash, so this is the rollback path, driven here
// through the app's real forms. Chromium only: each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)
// The server seals and opens the record with it; without it nothing is
// exchanged (CI's stack job generates one, shared with the tests).
test.beforeEach(() =>
  test.skip(
    !process.env.AUTH_FLOW_SECRET,
    'needs AUTH_FLOW_SECRET on the server (CI generates one)',
  ),
)

const FIXED = /^sb-.+-auth-token-code-verifier$/

/** Submit once the CAPTCHA token is in (the button enables). */
async function submit(page: Page, name: string) {
  const button = page.getByRole('button', { name })
  await expect(button).toBeEnabled({ timeout: 15_000 })
  await button.click()
}

/**
 * Opens the default template's link for the newest email to `email` in
 * this browser, and returns the callback URL it reached (with the code).
 */
async function openDefaultLink(
  page: Page,
  baseURL: string,
  email: string,
  type: 'signup' | 'recovery' | 'email_change',
) {
  const callbacks: string[] = []
  page.on('request', (r) => {
    if (r.url().startsWith(`${baseURL}/auth/callback`)) callbacks.push(r.url())
  })
  await page.goto(
    supabaseVerifyUrl(
      await emailTokenHash(email),
      `${baseURL}/auth/callback`,
      type,
    ),
  )
  expect(new URL(callbacks[0]).searchParams.has('code')).toBe(true)
  return callbacks[0]
}

const cookieNames = async (context: BrowserContext) =>
  (await context.cookies()).map((c) => c.name)

test('sign-up: the same browser’s code is exchanged once', async ({
  page,
  context,
  baseURL,
}) => {
  const email = uniqueEmail('flow-signup')
  await page.goto('/sign-up')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(randomPassword())
  await submit(page, 'Create account')
  await expect(page.getByText(/Check your inbox/)).toBeVisible()
  // The record is httpOnly, scoped to the callback.
  const record = (await context.cookies(`${baseURL}/auth/callback`)).find(
    (c) => c.name === 'es-email-flow',
  )
  expect(record).toMatchObject({ httpOnly: true, path: '/auth/callback' })

  const callback = await openDefaultLink(page, baseURL!, email, 'signup')
  // "/" sends a new account (no groups yet) on to the new-group form.
  await expect(page).toHaveURL(`${baseURL}/groups/new`)
  expect(await userOf(await context.cookies())).toBe(email)
  // Spent: the record and the fixed verifier are gone.
  const names = await context.cookies(`${baseURL}/auth/callback`)
  expect(names.map((c) => c.name)).not.toContain('es-email-flow')
  expect(names.some((c) => FIXED.test(c.name))).toBe(false)

  // A code is single-use.
  await page.goto(callback)
  await expect(page).toHaveURL(/\/sign-in\?error=link$/)
})

test('a reset: the code lands on /update-password', async ({
  page,
  context,
  baseURL,
}) => {
  const { email } = await signedInAccount('flow-reset')
  await page.goto('/forgot-password')
  await page.getByLabel('Email').fill(email)
  await submit(page, 'Send reset link')
  await expect(page.getByText(/If an account exists/)).toBeVisible()

  await openDefaultLink(page, baseURL!, email, 'recovery')
  await expect(page).toHaveURL(`${baseURL}/update-password`)
  expect(await userOf(await context.cookies())).toBe(email)
  expect(await cookieNames(context)).not.toContain('es-email-flow')
})

test('a guest’s email save: the code saves the same user', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await guestSession()
  await context.addCookies(guest.cookies.map((c) => ({ ...c, url: baseURL! })))
  const email = uniqueEmail('flow-guest')
  await page.goto('/')
  await page
    .getByRole('navigation', { name: 'Account' })
    .getByRole('link', { name: 'Save your demo' })
    .click()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Email me a link' }).click()
  await expect(page.getByText(/Check your inbox at/)).toBeVisible()

  await openDefaultLink(page, baseURL!, email, 'email_change')
  // password_pending (D6): the proxy asks for a password next.
  await expect(page).toHaveURL(/\/update-password/)
  expect(await identityOf(context)).toMatchObject({
    id: guest.id,
    anonymous: false,
    email,
  })
})

// #133: the fixed verifier cookie is browser-writable. Someone who can
// write this browser's cookies puts another flow's verifier there (as with
// a Google one) and sends the browser that flow's code. With no record
// that opens over that verifier, the code is never exchanged, so it isn't
// even spent: its own browser can still use it.
test('a substituted verifier and its code, without a record over it: never exchanged', async ({
  page,
  context,
  baseURL,
  request,
}) => {
  // The other flow: started elsewhere, its verifier and its code.
  const other = uniqueEmail('flow-other')
  const { client, cookies: otherCookies } = cookieJarClient()
  const { error } = await client.auth.signUp({
    email: other,
    password: randomPassword(),
    options: {
      captchaToken: DUMMY_CAPTCHA_TOKEN,
      emailRedirectTo: `${baseURL}/auth/callback`,
    },
  })
  expect(error).toBeNull()
  const verify = await request.get(
    supabaseVerifyUrl(await emailTokenHash(other), `${baseURL}/auth/callback`),
    { maxRedirects: 0 },
  )
  const code = new URL(verify.headers()['location']).searchParams.get('code')
  expect(code).toBeTruthy()
  const fixed = otherCookies().find((c) => FIXED.test(c.name))!

  // This browser: a pending email flow of its own (a real record), then
  // the other flow's verifier written over its fixed cookie.
  const mine = uniqueEmail('flow-mine')
  await page.goto('/sign-up')
  await page.getByLabel('Email').fill(mine)
  await page.getByLabel('Password').fill(randomPassword())
  await submit(page, 'Create account')
  await expect(page.getByText(/Check your inbox/)).toBeVisible()
  await context.addCookies([{ ...fixed, url: baseURL! }])

  await page.goto(`/auth/callback?code=${code}`)
  await expect(page).toHaveURL(/\/sign-in\?error=link$/)
  expect(await userOf(await context.cookies())).toBeNull()
  // The unproven verifier and the record are gone.
  expect(
    (await context.cookies(`${baseURL}/auth/callback`)).map((c) => c.name),
  ).not.toContain('es-email-flow')

  // Never exchanged: the other browser still can.
  const { data, error: exchangeError } =
    await client.auth.exchangeCodeForSession(code!)
  expect(exchangeError).toBeNull()
  expect(data.user?.email).toBe(other)
})
