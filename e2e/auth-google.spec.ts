import { type BrowserContext, expect, test } from '@playwright/test'
import { type GoogleFlow, sealGoogleFlow } from '../lib/auth/google-flow'
import { needsStack } from './support/auth'
import { identityOf, seededGuest, signInAs } from './support/guest'
import { expectNoAxeViolations } from './support/axe'

// Google sign-in and a guest saving with Google (#18 part B). The local
// stack can't reach Google, so (D4) the actions and the callback's checks
// are unit-tested with a mocked Auth client. Here: the flag is on and this
// build (local, against the local stack, with AUTH_FLOW_SECRET) may offer
// Google, so the buttons and arrival notices render; and the callback's
// refusal paths, driven by the flow cookie the Google action would set,
// leave a guest as it was. Without the secret (CI's secretless
// production-build job) nothing Google renders; the preview case is
// unit-tested (lib/deploy-env.test.ts), since an e2e build is never a
// preview.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')

const GOOGLE = /google/i

test('signed out, sign-in and sign-up offer Continue with Google', async ({
  page,
}) => {
  test.skip(
    FLOW_SECRET.length < 32,
    'needs AUTH_FLOW_SECRET on the server (CI generates one)',
  )
  for (const path of ['/sign-in', '/sign-up']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Continue with Google' }),
    ).toBeVisible()
  }
  // Back from Google without finishing: the notice says so and has focus.
  await page.goto('/sign-in?google=failed')
  const notice = page.getByText(
    'Google sign-in didn’t finish. Nothing changed.',
  )
  await expect(notice).toBeVisible()
  await expect(notice).toBeFocused()
  await expectNoAxeViolations(page)
})

test('signed out, without the flow secret, nothing Google renders', async ({
  page,
}) => {
  test.skip(
    FLOW_SECRET.length >= 32,
    'this build has AUTH_FLOW_SECRET, so it offers Google (test above)',
  )
  for (const path of ['/sign-in', '/sign-up', '/sign-up?google=failed']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: GOOGLE })).toHaveCount(0)
    await expect(page.getByText(GOOGLE)).toHaveCount(0)
  }
})

const FLOW = '0123456789abcdef0123456789abcdef'
// The server's AUTH_FLOW_SECRET: CI's stack job generates a throwaway one
// per run and exports it to both the server and this spec.
const FLOW_SECRET = process.env.AUTH_FLOW_SECRET ?? ''
// What supabase-js stores (JSON) as @supabase/ssr encodes it.
const VERIFIER = `base64-${Buffer.from(JSON.stringify('e2e-verifier')).toString('base64url')}`

/**
 * What the Google action leaves in the browser before Google: the flow's
 * PKCE verifier (named after the session cookie's storage key) and the
 * flow record sealed with it.
 */
async function startedFlow(
  context: BrowserContext,
  baseURL: string | undefined,
  flow: GoogleFlow,
  edit: Record<string, unknown> = {},
) {
  const session = (await context.cookies()).find((c) =>
    /^sb-[^.]+-auth-token(\.0)?$/.test(c.name),
  )
  const key = session!.name.replace(/\.0$/, '')
  const verifier = `${key}-flow-${FLOW}-code-verifier`
  const record = {
    ...JSON.parse(sealGoogleFlow(flow, VERIFIER, FLOW_SECRET)),
    ...edit,
  }
  await context.addCookies([
    { name: verifier, value: VERIFIER, url: baseURL! },
    {
      // As the action sets it: Path exactly /auth/callback (a url here
      // would give Playwright's default, the parent directory).
      name: 'es-google-flow',
      value: encodeURIComponent(JSON.stringify(record)),
      domain: new URL(baseURL!).hostname,
      path: '/auth/callback',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
  return verifier
}

test.describe('a guest', () => {
  test.beforeEach(needsStack)

  test('is offered "Save with Google" next to the email form', async ({
    page,
    context,
    baseURL,
  }) => {
    test.skip(
      FLOW_SECRET.length < 32,
      'needs AUTH_FLOW_SECRET on the server (CI generates one)',
    )
    await signInAs(context, baseURL, await seededGuest())
    await page.goto('/sign-up')
    await expect(
      page.getByRole('heading', { name: 'Save your demo as an account' }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Save with Google' }),
    ).toBeVisible()
    // Only the guest's own option: no signed-out "Continue with Google".
    await expect(page.getByRole('button', { name: GOOGLE })).toHaveCount(1)
    await expectNoAxeViolations(page)
    // The arrival notices a guest can land on (#22: axe on every state).
    for (const google of ['taken', 'email', 'failed']) {
      await page.goto(`/sign-up?google=${google}`)
      // Each notice takes focus once shown (ArrivalNotice).
      await expect(page.locator('[tabindex="-1"]:focus')).toBeVisible()
      await expectNoAxeViolations(page)
    }
  })

  for (const [query, landing, edit] of [
    [
      'error=invalid_request&error_code=identity_already_exists&error_description=Identity+is+already+linked+to+another+user',
      '/sign-up?google=taken',
      {},
    ],
    [
      'error=invalid_request&error_code=email_exists',
      '/sign-up?google=email',
      {},
    ],
    [
      'error=access_denied&error_description=The+user+denied',
      '/sign-up?google=failed',
      {},
    ],
    // A code nobody issued: real Auth refuses the exchange.
    ['code=00000000-0000-4000-8000-000000000000', '/sign-up?google=failed', {}],
    // The record edited into a sign-in: it no longer opens; no exchange.
    [
      'code=00000000-0000-4000-8000-000000000000',
      '/sign-in?google=failed',
      { mode: 'sign-in', guest: undefined },
    ],
  ] as const) {
    test(`${query.split('&')[0]}${'mode' in edit ? ', record edited' : ''} → ${landing}: the guest is as it was`, async ({
      page,
      context,
      baseURL,
    }) => {
      test.skip(
        FLOW_SECRET.length < 32,
        'needs AUTH_FLOW_SECRET, shared with the server (CI generates one)',
      )
      const guest = await seededGuest()
      await signInAs(context, baseURL, guest)
      const verifier = await startedFlow(
        context,
        baseURL,
        { mode: 'link', guest: guest.userId, next: '/', flow: FLOW },
        edit,
      )
      const res = await page.request.get(`/auth/callback?${query}`, {
        maxRedirects: 0,
      })
      expect(res.status()).toBe(303)
      const cache = res.headers()['cache-control']
      expect(cache).toMatch(/(^|, )private(,|$)/)
      expect(cache).toMatch(/(^|, )no-store(,|$)/)
      const to = new URL(res.headers()['location'])
      expect(to.pathname + to.search).toBe(landing)
      // No session cookie is written; the flow record is gone from the
      // browser, and so is this flow's verifier.
      const setCookie = res
        .headersArray()
        .filter((h) => h.name.toLowerCase() === 'set-cookie')
        .map((h) => h.value)
      expect(
        setCookie.some((v) => /^sb-[^=]+-auth-token(\.\d+)?=/.test(v)),
      ).toBe(false)
      expect(setCookie.find((v) => v.startsWith('es-google-flow='))).toMatch(
        /^es-google-flow=;.*Path=\/auth\/callback.*Max-Age=0/,
      )
      const left = (
        await context.cookies(new URL('/auth/callback', baseURL).href)
      ).map((c) => c.name)
      expect(left).not.toContain('es-google-flow')
      // An edited record's flow id isn't trusted: its verifier is left.
      if ('mode' in edit) expect(left).toContain(verifier)
      else expect(left).not.toContain(verifier)
      // Same user, still a guest: no email came from Google.
      expect(await identityOf(context)).toMatchObject({
        id: guest.userId,
        anonymous: true,
        email: '',
      })
    })
  }
})
