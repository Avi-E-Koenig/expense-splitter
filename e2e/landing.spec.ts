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

// WCAG 1.4.4 + 1.4.10 with the browser's own text size at 200% (what
// users set, and what the em media queries resolve against), not a CSS
// override: nothing may stick out past a 320 px viewport or be clipped.
for (const path of ['/', '/privacy']) {
  test(`${path} at 320 px with 200% browser text: nothing clipped`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'needs CDP Page.setFontSizes')
    await page.setViewportSize({ width: 320, height: 640 })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    await cdp.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    })
    await page.goto(path)
    const report = await page.evaluate(() => {
      const width = document.documentElement.clientWidth
      const wide = [...document.querySelectorAll('body *')]
        .filter((el) => {
          const r = el.getBoundingClientRect()
          // sr-only content is 1 px wide on purpose.
          return r.width > 1 && r.right > width + 1
        })
        .map((el) => `${el.tagName}: ${el.textContent?.slice(0, 30)}`)
      return {
        rootFont: getComputedStyle(document.documentElement).fontSize,
        scroll: document.documentElement.scrollWidth - width,
        wide,
      }
    })
    expect(report).toEqual({ rootFont: '32px', scroll: 0, wide: [] })
  })
}

// #64: link previews and crawl basics.
test('the landing page carries Open Graph and Twitter preview tags', async ({
  page,
}) => {
  await page.goto('/')
  const meta = (selector: string) =>
    page.locator(selector).first().getAttribute('content')
  expect(await meta('meta[property="og:title"]')).toBe(
    await page.getByRole('heading', { level: 1 }).textContent(),
  )
  expect(await meta('meta[property="og:url"]')).toBe(
    'https://split.avi-koenig.dev',
  )
  expect(await meta('meta[name="twitter:card"]')).toBe('summary_large_image')
  const image = await meta('meta[property="og:image"]')
  // Absolute (dev resolves it against the dev server, builds against
  // metadataBase).
  expect(image).toMatch(/^https?:\/\/[^/]+\/opengraph-image\?/)
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://split.avi-koenig.dev',
  )
})

test('the preview image, robots.txt, sitemap.xml and favicon.ico are served', async ({
  request,
}) => {
  const og = await request.get('/opengraph-image')
  expect(og.status()).toBe(200)
  expect(og.headers()['content-type']).toBe('image/png')
  const robots = await request.get('/robots.txt')
  expect(robots.status()).toBe(200)
  // A local or CI build is not production: everything is disallowed.
  expect(await robots.text()).toContain('Disallow: /')
  const sitemap = await request.get('/sitemap.xml')
  expect(sitemap.status()).toBe(200)
  expect(await sitemap.text()).not.toContain('/guest')
  const icon = await request.get('/favicon.ico')
  expect(icon.status()).toBe(200)
  expect(icon.headers()['content-type']).toMatch(/icon/)
})

test('/guest asks crawlers not to index it', async ({ page }) => {
  await page.goto('/guest')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex, nofollow',
  )
})
