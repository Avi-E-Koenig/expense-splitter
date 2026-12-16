// #17's hosted auth acceptance, automated (#75). The release candidate runs
// against staging; links come from the admin API (generate_link returns
// the token hash the email would carry), so no inbox and no email. One
// user per run, HOSTED_E2E_EMAIL (e2e+rel-<tag>@example.com), deleted by
// scripts/hosted-acceptance.sh on exit whatever happens here.
//
// Sign-in goes through the Auth API, not the form: the form needs a
// Turnstile token, and a preview build carries no site key (lib/deploy-env
// rejects Cloudflare's test keys). What's hosted is under test here: email
// confirmation, links, password policy. The forms are covered locally.
//
// CI logs are public to repo readers, so no failure may print a token
// hash, an access token or a password. Link navigation and the password
// fills run inside masked(): Playwright's errors and call logs carry full
// URLs (query included) and fill() values. URL checks compare and print
// the path only. Assertions see status and error code, never a body.
import { expect, test, type Browser, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import {
  TEST_EMAIL,
  hostedAdmin,
  targetsFromRepo,
} from '../scripts/hosted-admin.mjs'

const env = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}
const url = env('NEXT_PUBLIC_SUPABASE_URL')
const publishable = env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
const email = env('HOSTED_E2E_EMAIL')
if (!TEST_EMAIL.test(email))
  throw new Error('HOSTED_E2E_EMAIL is not e2e+rel-…')
const targets = targetsFromRepo()
const admin = hostedAdmin({
  url,
  key: process.env.SUPABASE_SECRET_KEY,
  targets,
  fetch: globalThis.fetch,
})
const password = () => `${randomBytes(18).toString('base64url')}-A1`
const authHeaders = {
  apikey: publishable,
  'content-type': 'application/json',
  'x-supabase-api-version': '2024-01-01',
}

/** Runs `fn`; any failure becomes `what` plus the page's path, nothing else. */
async function masked<T>(page: Page, what: string, fn: () => Promise<T>) {
  try {
    return await fn()
  } catch {
    throw new Error(`${what} (page path ${new URL(page.url()).pathname})`)
  }
}

/** Waits until the path satisfies `ok`; prints paths only. */
const waitForPath = (page: Page, what: string, ok: (path: string) => boolean) =>
  masked(page, `expected ${what}`, () =>
    page.waitForURL((u) => ok(u.pathname), { timeout: 15_000 }),
  )

/** A password sign-in through the Auth API: status and error code only. */
async function signIn(pw: string) {
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ email, password: pw }),
  })
  const body = await res.json()
  const code = typeof body.code === 'string' ? body.code : undefined
  return { status: res.status, code, token: () => body.access_token as string }
}

/** Opens an email link the way the email would, and presses its button. */
async function followLink(
  browser: Browser,
  tokenHash: string,
  type: 'signup' | 'recovery',
  button: string,
) {
  const context = await browser.newContext()
  const page = await context.newPage()
  const q = new URLSearchParams({ token_hash: tokenHash, type })
  await masked(page, `opening the ${type} link failed`, async () => {
    await page.goto(`/auth/callback?${q}`)
    await page.waitForURL((u) => u.pathname === '/auth/confirm', {
      timeout: 15_000,
    })
    await page
      .locator('main:visible')
      .getByRole('button', { name: button })
      .click()
  })
  return { context, page }
}

test('sign-up confirmation and password reset work against hosted Auth', async ({
  browser,
}) => {
  const first = password()
  const { tokenHash } = await admin.signupLink(email, first)

  await test.step('an unconfirmed account cannot sign in', async () => {
    const { status, code } = await signIn(first)
    expect({ status, code }).toEqual({
      status: 400,
      code: 'email_not_confirmed',
    })
  })

  await test.step('the confirmation link signs the user in', async () => {
    const { context, page } = await followLink(
      browser,
      tokenHash,
      'signup',
      'Confirm and sign in',
    )
    await waitForPath(
      page,
      'to leave /auth/confirm, signed in',
      (p) => p !== '/auth/confirm' && p !== '/sign-in',
    )
    const session = new RegExp(`^sb-${targets.staging}-auth-token(\\.\\d+)?$`)
    const names = (await context.cookies()).map((c) => c.name)
    expect(names.some((n) => session.test(n))).toBe(true)
    await context.close()
    expect((await signIn(first)).status).toBe(200)
  })

  await test.step('hosted Auth refuses a 7-character password', async () => {
    const signedIn = await signIn(first)
    expect(signedIn.status).toBe(200)
    const res = await fetch(`${url}/auth/v1/user`, {
      method: 'PUT',
      headers: { ...authHeaders, authorization: `Bearer ${signedIn.token()}` },
      body: JSON.stringify({ password: 'Aa1-bcd' }),
    })
    const { code } = await res.json()
    expect({ status: res.status, code }).toEqual({
      status: 422,
      code: 'weak_password',
    })
  })

  const second = password()
  await test.step('the reset link leads to a new password', async () => {
    const { context, page } = await followLink(
      browser,
      await admin.recoveryLink(email),
      'recovery',
      'Continue',
    )
    await waitForPath(page, '/update-password', (p) => p === '/update-password')
    const form = page.locator('form:visible')
    // Playwright's fill() logs the value it types on failure.
    await masked(page, 'filling the new password failed', async () => {
      await form.getByLabel('New password', { exact: true }).fill(second)
      await form.getByLabel('Repeat the new password').fill(second)
    })
    await form.getByRole('button', { name: 'Save password' }).click()
    await expect(
      page.locator('main:visible').getByText('Your password is updated.'),
    ).toBeVisible()
    await context.close()
  })

  await test.step('the new password works and the old one does not', async () => {
    expect((await signIn(second)).status).toBe(200)
    const { status, code } = await signIn(first)
    expect({ status, code }).toEqual({
      status: 400,
      code: 'invalid_credentials',
    })
  })
})
