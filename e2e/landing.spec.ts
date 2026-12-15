import { expect, test } from '@playwright/test'

test('the hero CTAs are the first things Tab reaches after the header', async ({
  page,
}) => {
  await page.goto('/')
  // Layout header first: the theme toggle.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Dark theme' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Try as guest' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Sign up' })).toBeFocused()
})

test('the CTAs point at guest entry and sign-up', async ({ page }) => {
  await page.goto('/')
  await expect(
    page.getByRole('link', { name: 'Try as guest' }),
  ).toHaveAttribute('href', '/guest')
  await expect(page.getByRole('link', { name: 'Sign up' })).toHaveAttribute(
    'href',
    '/sign-up',
  )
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
