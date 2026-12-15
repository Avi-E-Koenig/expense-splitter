import { expect, test, type Page } from '@playwright/test'

const DARK_BG = 'rgb(10, 13, 19)' // tokens.css --color-bg-primary, dark
const LIGHT_BG = 'rgb(246, 248, 251)' // tokens.css --color-bg-primary, light

const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor)

/** Collects React hydration errors and any other console error. */
function watchConsole(page: Page) {
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  return problems
}

for (const scheme of ['dark', 'light'] as const) {
  test(`follows a ${scheme} OS by default`, async ({ page }) => {
    const problems = watchConsole(page)
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('/')

    await expect(page.locator('html')).not.toHaveAttribute('data-theme')
    expect(await background(page)).toBe(scheme === 'dark' ? DARK_BG : LIGHT_BG)
    await expect(
      page.getByRole('button', { name: 'Dark theme' }),
    ).toHaveAttribute('aria-pressed', String(scheme === 'dark'))
    expect(problems).toEqual([])
  })
}

test('the toggle is a 44px touch target', async ({ page }) => {
  await page.goto('/')
  const box = await page
    .getByRole('button', { name: 'Dark theme' })
    .boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
})

test('the toggle persists across a hard reload', async ({ page }) => {
  const problems = watchConsole(page)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')

  await page.getByRole('button', { name: 'Dark theme' }).click()
  expect(await background(page)).toBe(DARK_BG)

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(
    page.getByRole('button', { name: 'Dark theme' }),
  ).toHaveAttribute('aria-pressed', 'true')
  expect(problems).toEqual([])
})

test('a saved theme is applied before <body> exists (no flash)', async ({
  page,
}) => {
  // OS says light, the saved choice says dark. Record the theme at the
  // moment the parser creates <body>: anything painted is painted after it.
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => {
    localStorage.setItem('theme', 'dark')
    new MutationObserver((_, observer) => {
      if (!document.body) return
      const html = document.documentElement
      html.dataset.themeAtBody = html.getAttribute('data-theme') ?? 'none'
      observer.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  await page.goto('/')

  await expect(page.locator('html')).toHaveAttribute(
    'data-theme-at-body',
    'dark',
  )
})
