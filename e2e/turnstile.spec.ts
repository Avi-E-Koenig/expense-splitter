import { expect, test } from '@playwright/test'

// The real Cloudflare script with the always-pass test site key
// (NEXT_PUBLIC_TURNSTILE_SITE_KEY must be set for the build). Needs
// internet access to challenges.cloudflare.com.
test.skip(
  !process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
  'needs NEXT_PUBLIC_TURNSTILE_SITE_KEY (test key) at build time',
)

test('issues a token, resets it and drops it on unmount', async ({ page }) => {
  await page.goto('/e2e-fixtures/turnstile')
  const output = page.locator('output')
  await expect(output).toHaveText('XXXX.DUMMY.TOKEN.XXXX', { timeout: 20_000 })

  await page.getByRole('button', { name: 'Reset' }).click()
  // reset() clears the used token at once, then a fresh one arrives.
  await expect(output).toHaveText('XXXX.DUMMY.TOKEN.XXXX', { timeout: 20_000 })

  await page.getByRole('button', { name: 'Unmount' }).click()
  await expect(output).toHaveText('none')
  await page.getByRole('button', { name: 'Mount' }).click()
  await expect(output).toHaveText('XXXX.DUMMY.TOKEN.XXXX', { timeout: 20_000 })
})

test('shows a visible error when the script cannot load', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.abort(),
  )
  await page.goto('/e2e-fixtures/turnstile')
  await expect(page.getByText(/human check couldn’t load/)).toBeVisible()
  await expect(page.locator('output')).toHaveText('none')
})
