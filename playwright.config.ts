import { defineConfig, devices } from '@playwright/test'

// Specs run against a production build (next build && next start), never
// the dev server: dev overlays and unminified CSS skew axe and timing, and
// the no-flash check must see the real HTML. BASE_URL points the suite at
// another server and skips webServer.
const port = Number(process.env.PORT ?? 3100)
const baseURL = process.env.BASE_URL ?? `http://localhost:${port}`

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/.output/results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [
        ['github'],
        ['html', { open: 'never', outputFolder: 'e2e/.output/report' }],
      ]
    : 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // axe runs in Chromium only; theme behaviour is checked in every engine.
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testIgnore: /a11y\.spec/,
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testIgnore: /a11y\.spec/,
    },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `npm run build && npm run start -- --port ${port}`,
        url: baseURL,
        // Always start our own server: reusing whatever answers on the port
        // could silently test another checkout. Use BASE_URL to target one.
        reuseExistingServer: false,
        timeout: 240_000,
      },
})
