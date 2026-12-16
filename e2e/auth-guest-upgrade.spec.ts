import { expect, test } from '@playwright/test'
import {
  ageSession,
  cookieJarClient,
  emailCount,
  emailText,
  emailTokenHash,
  guestSession,
  needsDb,
  needsStack,
  passwordWorks,
  randomPassword,
  uniqueEmail,
} from './support/auth'

// A guest saving their demo as an account (#18, docs/guest-upgrade.md).
// Against the local stack: Chromium only, and each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')
test.beforeEach(needsStack)

test.describe('Auth, as the plan relies on it', () => {
  test('a guest can’t set a password before it has an email', async () => {
    const guest = await guestSession()
    const { client } = cookieJarClient(guest.cookies)
    const email = uniqueEmail('guest-onecall')
    const { error } = await client.auth.updateUser({
      email,
      password: randomPassword(),
    })
    expect(error).not.toBeNull()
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
    expect(saved.data.user?.user_metadata.password_pending).toBeNull()
    expect(await passwordWorks(email, password)).toBe(true)
  })
})
