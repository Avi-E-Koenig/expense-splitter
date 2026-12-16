import { defineConfig, devices } from '@playwright/test'

// The hosted auth acceptance (#75): the release candidate, already running
// against staging, at BASE_URL. Never part of `npm run test:e2e` (that
// config's testDir is ./e2e): it needs staging's secret key and creates a
// real staging user. Chromium only; no retries, so one run makes one user.
export default defineConfig({
  testDir: './e2e-hosted',
  outputDir: './e2e/.output/hosted-results',
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3100',
    // Off, and never uploaded: they would hold token hashes and passwords.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    ...devices['Desktop Chrome'],
  },
})
