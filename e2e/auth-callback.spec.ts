import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import {
  DUMMY_CAPTCHA_TOKEN,
  appEmailLink,
  cookieJarClient,
  needsStack,
  randomPassword,
  supabaseVerifyUrl,
  uniqueEmail,
  userOf,
} from './support/auth'

// The auth spec runs in Chromium only: it checks server behaviour, not
// rendering, and each run creates users.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')

const sessionCookie = (cookies: { name: string }[]) =>
  cookies.find((c) => /^sb-.+-auth-token(\.0)?$/.test(c.name))

test.describe('/auth/callback errors (no stack needed)', () => {
  test('a Supabase error goes to /sign-in?error=link, not its text', async ({
    request,
  }) => {
    const res = await request.get(
      '/auth/callback?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid',
      { maxRedirects: 0 },
    )
    expect(res.status()).toBe(303)
    const location = new URL(res.headers()['location'])
    expect(location.pathname + location.search).toBe('/sign-in?error=link')
  })

  test('an off-site next never leaves the site', async ({
    request,
    baseURL,
  }) => {
    for (const next of ['//evil.example', 'https://evil.example', '/\\evil']) {
      const res = await request.get(
        `/auth/callback?next=${encodeURIComponent(next)}`,
        { maxRedirects: 0 },
      )
      const location = new URL(res.headers()['location'])
      expect(location.origin).toBe(new URL(baseURL!).origin)
    }
  })
})

test.describe('/auth/callback with Supabase', () => {
  test.beforeEach(needsStack)

  async function signUp(baseURL: string) {
    const email = uniqueEmail('callback')
    const { client, cookies } = cookieJarClient()
    // CAPTCHA is on locally too: this is the positive path at the API.
    const { error } = await client.auth.signUp({
      email,
      password: randomPassword(),
      options: {
        captchaToken: DUMMY_CAPTCHA_TOKEN,
        emailRedirectTo: `${baseURL}/auth/callback`,
      },
    })
    expect(error).toBeNull()
    // Our template (supabase/templates/confirmation.html) links to
    // /auth/callback?token_hash=<hash>&type=signup.
    const link = await appEmailLink(email, 'signup')
    const tokenHash = new URL(link, baseURL).searchParams.get('token_hash')!
    return { email, link, tokenHash, cookies: cookies() }
  }

  test('same browser: the PKCE code is exchanged server-side', async ({
    page,
    context,
    baseURL,
  }) => {
    const { email, tokenHash, cookies } = await signUp(baseURL!)
    // The browser that signed up holds the code verifier cookies
    // (supabase-js keeps one per flow plus an index).
    expect(cookies.some((c) => c.name.endsWith('-code-verifier'))).toBe(true)
    await context.addCookies(cookies.map((c) => ({ ...c, url: baseURL! })))

    const callbacks: string[] = []
    page.on('request', (r) => {
      if (r.url().startsWith(`${baseURL}/auth/callback`)) {
        callbacks.push(r.url())
      }
    })
    // Our templates skip it, but Supabase's verify endpoint still turns a
    // PKCE hash into a ?code= for the callback (as OAuth does).
    await page.goto(supabaseVerifyUrl(tokenHash, `${baseURL}/auth/callback`))
    // The callback lands on "/", which sends a new account (no groups yet)
    // on to the new-group form (#130).
    await expect(page).toHaveURL(`${baseURL}/groups/new`)
    expect(new URL(callbacks[0]).searchParams.has('code')).toBe(true)
    expect(sessionCookie(await context.cookies())).toBeTruthy()
    // Auth, not just the cookie, says it's this user.
    expect(await userOf(await context.cookies())).toBe(email)

    // A code is single-use.
    await page.goto(callbacks[0])
    await expect(page).toHaveURL(/\/sign-in\?error=link$/)
  })

  test('another device: a token_hash link signs in only after the confirm button', async ({
    page,
    context,
    baseURL,
  }) => {
    const { email, link: callback } = await signUp(baseURL!)

    // Opening the link (a mail scanner, a forwarded link) signs no one in.
    await page.goto(callback)
    await expect(page).toHaveURL(/\/auth\/confirm\?/)
    expect(sessionCookie(await context.cookies())).toBeFalsy()
    await expect(
      page.getByRole('heading', { name: 'Confirm your email' }),
    ).toBeVisible()
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(violations).toEqual([])

    await page.getByRole('button', { name: 'Confirm and sign in' }).click()
    await expect(page).toHaveURL(`${baseURL}/groups/new`)
    expect(sessionCookie(await context.cookies())).toBeTruthy()
    // Auth, not just the cookie, says it's this user.
    expect(await userOf(await context.cookies())).toBe(email)

    // Signed in now: a second link shows a choice, and the used token fails.
    await page.goto(callback)
    await expect(page.getByText(/You’re signed in as/)).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Stay signed in' }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Confirm and sign in' }).click()
    await expect(page).toHaveURL(/\/sign-in\?error=link$/)
  })
})
