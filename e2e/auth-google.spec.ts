import { type BrowserContext, expect, test } from '@playwright/test'
import { needsStack } from './support/auth'
import { identityOf, seededGuest, signInAs } from './support/guest'

// Google sign-in and a guest saving with Google (#18 part B). The local
// stack can't reach Google, so (D4) the actions and the callback's checks
// are unit-tested with a mocked Auth client. Here: the launch flag is off,
// so nothing Google renders; and the callback's refusal paths, driven by
// the flow cookie the Google action would set, leave a guest as it was.
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')

const GOOGLE = /google/i

test('signed out, with the flag off, sign-in and sign-up show no Google button', async ({
  page,
}) => {
  for (const path of ['/sign-in', '/sign-up', '/sign-up?google=failed']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: GOOGLE })).toHaveCount(0)
    await expect(page.getByText(GOOGLE)).toHaveCount(0)
  }
})

const flowCookie = (
  context: BrowserContext,
  baseURL: string | undefined,
  flow: object,
) =>
  context.addCookies([
    {
      name: 'es-google-flow',
      value: encodeURIComponent(JSON.stringify(flow)),
      url: new URL('/auth/callback', baseURL).href,
      httpOnly: true,
    },
  ])

test.describe('a guest', () => {
  test.beforeEach(needsStack)

  test('sees no "Save with Google" while the flag is off', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInAs(context, baseURL, await seededGuest())
    await page.goto('/sign-up')
    await expect(
      page.getByRole('heading', { name: 'Save your demo as an account' }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: GOOGLE })).toHaveCount(0)
  })

  for (const [query, outcome] of [
    [
      'error=invalid_request&error_code=identity_already_exists&error_description=Identity+is+already+linked+to+another+user',
      'taken',
    ],
    ['error=invalid_request&error_code=email_exists', 'email'],
    ['error=access_denied&error_description=The+user+denied', 'failed'],
    // A code nobody issued: the exchange fails, nothing is written.
    ['code=00000000-0000-4000-8000-000000000000', 'failed'],
  ] as const) {
    test(`a link refused as ${outcome} (${query.split('&')[0]}) leaves the guest as it was`, async ({
      page,
      context,
      baseURL,
    }) => {
      const guest = await seededGuest()
      await signInAs(context, baseURL, guest)
      await flowCookie(context, baseURL, {
        mode: 'link',
        guest: guest.userId,
        next: '/',
      })
      const res = await page.request.get(`/auth/callback?${query}`, {
        maxRedirects: 0,
      })
      expect(res.status()).toBe(303)
      expect(res.headers()['cache-control']).toMatch(/no-store/)
      const to = new URL(res.headers()['location'])
      expect(to.pathname + to.search).toBe(`/sign-up?google=${outcome}`)
      // The flow cookie is spent; no session cookie is written.
      const setCookie = res
        .headersArray()
        .filter((h) => h.name.toLowerCase() === 'set-cookie')
      expect(
        setCookie.some((h) => h.value.startsWith('es-google-flow=;')),
      ).toBe(true)
      expect(
        setCookie.some((h) => /^sb-[^=]+-auth-token(\.\d+)?=/.test(h.value)),
      ).toBe(false)
      // Same user, still a guest: no email came from Google.
      expect(await identityOf(context)).toMatchObject({
        id: guest.userId,
        anonymous: true,
        email: '',
      })
    })
  }
})
