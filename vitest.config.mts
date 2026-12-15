import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Playwright specs live in e2e/; database tests in test/db/ have their own
// config (vitest.db.config.mts). Two projects:
// - dom:   UI + browser-API tests (jsdom, with test/setup.ts).
// - money: the pure money domain (lib/money/**) in plain Node, so no browser
//          globals or DOM setup can leak into it.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./', import.meta.url)) },
  },
  test: {
    globals: true,
    exclude: ['node_modules/**', '.next/**', 'e2e/**'],
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          setupFiles: ['./test/setup.ts'],
          include: ['**/*.test.{ts,tsx}'],
          // test/db/** needs a database: `npm run test:db`.
          exclude: [
            'node_modules/**',
            '.next/**',
            'e2e/**',
            'lib/money/**',
            'test/db/**',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'money',
          environment: 'node',
          include: ['lib/money/**/*.test.ts'],
        },
      },
    ],
  },
})
