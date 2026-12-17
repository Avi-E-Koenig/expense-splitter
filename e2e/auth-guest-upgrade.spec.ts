import { type Page, expect, test } from '@playwright/test'
import {
  ageSession,
  appEmailLink,
  cookieJarClient,
  emailCount,
  emailText,
  emailTokenHash,
  guestSession,
  needsDb,
  needsStack,
  passwordWorks,
  randomPassword,
  signedInAccount,
  uniqueEmail,
} from './support/auth'
import { identityOf, seededGuest, signInAs } from './support/guest'
import { expectNoAxeViolations } from './support/axe'

// A guest saving their demo as an account (#18, docs/guest-upgrade.md).
// Against the local stack: Chromium only, and each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

test.describe('Auth, as the plan relies on it', () => {
  // Settled in CI (#113's first run): Auth accepts both in one call. The
  // app never sends that: the email goes first, the password after the
  // link (D6), so an address is proven before it can sign in.
  test('Auth would take an email and a password in one call', async () => {
    const guest = await guestSession()
    const { client } = cookieJarClient(guest.cookies)
    const { error } = await client.auth.updateUser({
      email: uniqueEmail('guest-onecall'),
      password: randomPassword(),
    })
    expect(error).toBeNull()
  })

  test('an old guest session: email (no CAPTCHA), one link to the new address, same uid, then a password with no code', async () => {
    needsDb()
    const guest = await guestSession()
    // Past secure_password_change's window, like a guest from last week.
    await ageSession(guest.cookies)
    const { client } = cookieJarClient(guest.cookies)
    const email = uniqueEmail('guest-upgrade')

    // No captchaToken: PUT /user isn't behind CAPTCHA.
    const asked = await client.auth.updateUser({
      email,
      data: { password_pending: true },
    })
    expect(asked.error).toBeNull()

    // Only the new address, which has no old one to double-confirm.
    const tokenHash = await emailTokenHash(email)
    expect(await emailCount(email)).toBe(1)
    // The template's guest branch: there is no old address to name.
    const text = await emailText(email)
    expect(text).toContain(
      `Confirm ${email} to save your Expense Splitter demo as an account.`,
    )
    expect(text).not.toContain('change of your Expense Splitter email')

    const verified = await client.auth.verifyOtp({
      token_hash: tokenHash,
      type: 'email_change',
    })
    expect(verified.error).toBeNull()
    const { data } = await client.auth.getUser()
    expect(data.user).toMatchObject({
      id: guest.id,
      email,
      is_anonymous: false,
      user_metadata: { password_pending: true },
    })

    const password = randomPassword()
    const saved = await client.auth.updateUser({
      password,
      data: { password_pending: null },
    })
    expect(saved.error).toBeNull()
    // Auth drops a key set to null: the flag is gone, not null.
    expect(saved.data.user?.user_metadata).not.toHaveProperty(
      'password_pending',
    )
    expect(await passwordWorks(email, password)).toBe(true)
  })
})

const header = (page: Page) => page.getByRole('navigation', { name: 'Account' })

/** The demo's Trip to Japan, with a known expense: the data is still there. */
async function expectJapanDemo(page: Page, path: string) {
  await page.goto(path)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Trip to Japan' }),
  ).toBeVisible()
  await expect(page.getByText('Convenience store runs').first()).toBeVisible()
}

async function askToSave(page: Page, email: string) {
  await page.goto('/')
  await header(page).getByRole('link', { name: 'Save your demo' }).click()
  await expect(
    page.getByRole('heading', { name: 'Save your demo as an account' }),
  ).toBeVisible()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Email me a link' }).click()
}

test('a guest saves the demo: email link, a required password, the same user and groups', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await seededGuest()
  await signInAs(context, baseURL, guest)
  const groupPath = `/groups/${guest.groups.grp_japan_2024}`
  const email = uniqueEmail('guest-save')

  await askToSave(page, email)
  await expect(page.getByText(/Check your inbox at/)).toBeVisible()
  await expectNoAxeViolations(page)
  // Nothing changes until the link is opened.
  expect(await identityOf(context)).toMatchObject({
    id: guest.userId,
    anonymous: true,
  })

  await page.goto(await appEmailLink(email, 'email_change'))
  await expect(page.getByText(/saves your guest demo/)).toBeVisible()
  await expectNoAxeViolations(page)
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page).toHaveURL(`${baseURL}/update-password?welcome=1`)
  await expect(
    page.getByRole('heading', { name: 'Set a password to finish' }),
  ).toBeVisible()
  await expectNoAxeViolations(page)
  expect(await identityOf(context)).toMatchObject({
    id: guest.userId,
    anonymous: false,
    email,
  })

  // An abandoned flow: every page leads back here until a password is set.
  for (const path of ['/', groupPath, '/sign-up']) {
    await page.goto(path)
    await expect(page).toHaveURL(`${baseURL}/update-password?welcome=1`)
  }
  await page.goto('/privacy')
  await expect(page).toHaveURL(`${baseURL}/privacy`)

  const password = randomPassword()
  await page.goto('/update-password?welcome=1')
  await page.getByLabel('New password', { exact: true }).fill(password)
  await page.getByLabel('Repeat the new password').fill(password)
  await page.getByRole('button', { name: 'Save password' }).click()
  await expect(page.getByText('Your password is updated.')).toBeVisible()

  // The JWT was refreshed: the app opens at once, with the demo's data.
  await expectJapanDemo(page, groupPath)
  await expect(page).toHaveURL(`${baseURL}${groupPath}`)
  await expect(header(page).getByText(email)).toBeVisible()
  expect(await identityOf(context)).toMatchObject({
    id: guest.userId,
    anonymous: false,
    email,
  })
  expect(await passwordWorks(email, password)).toBe(true)
})

test('an abandoned save, signed out: a reset link finishes it', async ({
  page,
  context,
}) => {
  const guest = await seededGuest()
  const { client, cookies } = cookieJarClient(guest.cookies)
  const email = uniqueEmail('guest-abandon')
  expect(
    (await client.auth.updateUser({ email, data: { password_pending: true } }))
      .error,
  ).toBeNull()
  expect(
    (
      await client.auth.verifyOtp({
        token_hash: await emailTokenHash(email),
        type: 'email_change',
      })
    ).error,
  ).toBeNull()
  // Signed out: the cookies are gone, no password exists.
  await client.auth.signOut({ scope: 'local' })
  expect(cookies().filter((c) => c.value)).toEqual([])

  await page.goto('/forgot-password')
  await page.getByLabel('Email').fill(email)
  await expect(
    page.getByRole('button', { name: 'Send reset link' }),
  ).toBeEnabled({
    timeout: 15_000,
  })
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText(/sent it a link/)).toBeVisible()
  await page.goto(await appEmailLink(email, 'recovery'))
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/update-password/)
  await expect(
    page.getByRole('heading', { name: 'Set a password to finish' }),
  ).toBeVisible()

  const password = randomPassword()
  await page.getByLabel('New password', { exact: true }).fill(password)
  await page.getByLabel('Repeat the new password').fill(password)
  await page.getByRole('button', { name: 'Save password' }).click()
  await expect(page.getByText('Your password is updated.')).toBeVisible()
  await page.goto('/')
  await expect(page).not.toHaveURL(/update-password/)
  expect(await identityOf(context)).toMatchObject({ id: guest.userId, email })
  expect(await passwordWorks(email, password)).toBe(true)
})

test('an email that already has an account is refused; the guest is unchanged', async ({
  page,
  context,
  baseURL,
}) => {
  const taken = await signedInAccount('guest-taken')
  const guest = await seededGuest()
  await signInAs(context, baseURL, guest)

  await askToSave(page, taken.email)
  await expect(page.getByText(/already has an account/)).toBeVisible()
  await expectNoAxeViolations(page)
  expect(await identityOf(context)).toMatchObject({
    id: guest.userId,
    anonymous: true,
  })
  expect(await emailCount(taken.email)).toBe(1) // only its own confirmation
  await expectJapanDemo(page, `/groups/${guest.groups.grp_japan_2024}`)
  expect(await passwordWorks(taken.email, taken.password)).toBe(true)
})

// Auth's one-email-a-minute limit is 1 s locally (max_frequency): the
// wait message is unit-tested (guestSaveOutcome).
test('a guest who asks and never opens the link keeps working as a guest', async ({
  page,
  context,
  baseURL,
}) => {
  const guest = await seededGuest()
  await signInAs(context, baseURL, guest)
  await askToSave(page, uniqueEmail('guest-unopened'))
  await expect(page.getByText(/Check your inbox at/)).toBeVisible()

  const groupPath = `/groups/${guest.groups.grp_japan_2024}`
  await expectJapanDemo(page, groupPath)
  await expect(page).toHaveURL(`${baseURL}${groupPath}`)
  await expect(
    header(page).getByRole('link', { name: 'Save your demo' }),
  ).toBeVisible()
  expect(await identityOf(context)).toMatchObject({
    id: guest.userId,
    anonymous: true,
  })
})

test('another guest’s link opened here: nothing is saved, and this guest keeps their session and demo', async ({
  page,
  context,
  baseURL,
}) => {
  const mine = await seededGuest()
  await signInAs(context, baseURL, mine)
  const other = await guestSession()
  const email = uniqueEmail('guest-other-link')
  const { client } = cookieJarClient(other.cookies)
  expect((await client.auth.updateUser({ email })).error).toBeNull()

  await page.goto(await appEmailLink(email, 'email_change'))
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page).toHaveURL(/\/sign-in\?error=link$/)
  expect(await identityOf(context)).toMatchObject({
    id: mine.userId,
    anonymous: true,
  })
  await expectJapanDemo(page, `/groups/${mine.groups.grp_japan_2024}`)
})
