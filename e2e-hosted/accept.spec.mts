// #17's hosted auth acceptance, automated (#75). The release candidate runs
// against staging; links come from the admin API (generate_link returns
// the token hash the email would carry), so no inbox and no email. One
// user per run, HOSTED_E2E_EMAIL (e2e+<run>@example.com); the workflow's
// cleanup step deletes it whatever happens here.
//
// Sign-in goes through the Auth API, not the form: the form needs a
// Turnstile token, and a preview build carries no site key (lib/deploy-env
// rejects Cloudflare's test keys). What's hosted is under test here: email
// confirmation, links, password policy. The forms are covered locally.
import { expect, test, type Browser } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import {
  TEST_EMAIL,
  hostedAdmin,
  stagingRefFromRepo,
} from '../scripts/hosted-admin.mjs'

const env = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}
const url = env('NEXT_PUBLIC_SUPABASE_URL')
const publishable = env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
const email = env('HOSTED_E2E_EMAIL')
if (!TEST_EMAIL.test(email)) throw new Error('HOSTED_E2E_EMAIL is not e2e+…')
const stagingRef = stagingRefFromRepo()
const admin = hostedAdmin({
  url,
  key: process.env.SUPABASE_SECRET_KEY,
  stagingRef,
  fetch: globalThis.fetch,
})
const password = () => `${randomBytes(18).toString('base64url')}-A1`

/** A password sign-in through the Auth API: status and error code. */
async function signIn(pw: string) {
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: publishable,
      'content-type': 'application/json',
      'x-supabase-api-version': '2024-01-01',
    },
    body: JSON.stringify({ email, password: pw }),
  })
  const body = await res.json()
  return {
    status: res.status,
    code: body.code as string | undefined,
    token: body.access_token as string | undefined,
  }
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
  await page.goto(`/auth/callback?${q}`)
  await expect(page).toHaveURL(/\/auth\/confirm\?/)
  await page
    .locator('main:visible')
    .getByRole('button', { name: button })
    .click()
  return { context, page }
}

test('sign-up confirmation and password reset work against hosted Auth', async ({
  browser,
}) => {
  const first = password()
  const { tokenHash } = await admin.signupLink(email, first)

  await test.step('an unconfirmed account cannot sign in', async () => {
    expect(await signIn(first)).toMatchObject({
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
    await expect(page).not.toHaveURL(/\/(auth\/confirm|sign-in)/)
    const cookies = await context.cookies()
    expect(
      cookies.some((c) =>
        new RegExp(`^sb-${stagingRef}-auth-token(\\.\\d+)?$`).test(c.name),
      ),
    ).toBe(true)
    await context.close()
    expect((await signIn(first)).status).toBe(200)
  })

  await test.step('hosted Auth refuses a 7-character password', async () => {
    const { token } = await signIn(first)
    const res = await fetch(`${url}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        apikey: publishable,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-supabase-api-version': '2024-01-01',
      },
      body: JSON.stringify({ password: 'Aa1-bcd' }),
    })
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('weak_password')
  })

  const second = password()
  await test.step('the reset link leads to a new password', async () => {
    const { context, page } = await followLink(
      browser,
      await admin.recoveryLink(email),
      'recovery',
      'Continue',
    )
    await expect(page).toHaveURL(/\/update-password$/)
    const form = page.locator('form:visible')
    await form.getByLabel('New password', { exact: true }).fill(second)
    await form.getByLabel('Repeat the new password').fill(second)
    await form.getByRole('button', { name: 'Save password' }).click()
    await expect(
      page.locator('main:visible').getByText('Your password is updated.'),
    ).toBeVisible()
    await context.close()
  })

  await test.step('the new password works and the old one does not', async () => {
    expect((await signIn(second)).status).toBe(200)
    expect(await signIn(first)).toMatchObject({
      status: 400,
      code: 'invalid_credentials',
    })
  })
})
