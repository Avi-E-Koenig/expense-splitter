import { expect, test } from '@playwright/test'
import { GUEST_DEMO_LIVE, SIGN_UP_LIVE } from '../lib/features'

// The CTAs follow the launch flags (lib/features.ts); every combination is
// unit-tested in app/_landing/hero-actions.test.tsx. Here: the live build.
test('the hero shows each entry point only when its route is live', async ({
  page,
}) => {
  await page.goto('/')
  const hero = page.getByRole('main')
  const guest = hero.getByRole('link', { name: 'Try as guest' })
  const signUp = hero.getByRole('link', { name: 'Sign up' })
  if (GUEST_DEMO_LIVE) await expect(guest).toHaveAttribute('href', '/guest')
  else await expect(guest).toHaveCount(0)
  if (SIGN_UP_LIVE) await expect(signUp).toHaveAttribute('href', '/sign-up')
  else await expect(signUp).toHaveCount(0)
  if (!GUEST_DEMO_LIVE || !SIGN_UP_LIVE)
    await expect(hero.getByText(/opening soon/)).toBeVisible()
})

test('Tab goes from the header to the first live hero link', async ({
  page,
}) => {
  await page.goto('/')
  // The header's tab stops, in order (#17): skip link, brand, account,
  // theme.
  const header = [
    page.getByRole('link', { name: 'Skip to content' }),
    page.getByRole('banner').getByRole('link', { name: 'Expense Splitter' }),
    page.getByRole('navigation', { name: 'Account' }).getByRole('link'),
    page.getByRole('button', { name: 'Dark theme' }),
  ]
  for (const stop of header) {
    await page.keyboard.press('Tab')
    await expect(stop).toBeFocused()
  }
  await page.keyboard.press('Tab')
  const first = GUEST_DEMO_LIVE
    ? 'Try as guest'
    : SIGN_UP_LIVE
      ? 'Sign up'
      : 'Read the privacy page'
  await expect(page.getByRole('link', { name: first })).toBeFocused()
})

test('the footer reaches the privacy page', async ({ page }) => {
  await page.goto('/')
  await page
    .getByRole('contentinfo')
    .getByRole('link', { name: 'Privacy' })
    .click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy')
})

test('nothing animates with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const moving = await page.evaluate(
    () =>
      [...document.querySelectorAll('*')]
        .map((el) => getComputedStyle(el))
        .filter(
          (s) =>
            s.animationName !== 'none' ||
            s.transitionDuration.split(',').some((d) => parseFloat(d) > 0),
        ).length,
  )
  expect(moving).toBe(0)
})

test('the landing page loads no raster images and no third-party requests', async ({
  page,
  baseURL,
}) => {
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  await page.goto('/', { waitUntil: 'networkidle' })
  const origin = new URL(baseURL!).origin
  expect(requests.filter((u) => !u.startsWith(origin))).toEqual([])
  expect(
    requests.filter((u) => /\.(png|jpe?g|webp|avif|gif)(\?|$)/.test(u)),
  ).toEqual([])
})
