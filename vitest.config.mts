import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Playwright specs live in e2e/; database tests in test/db/ have their own
// config (vitest.db.config.mts). Two projects:
// - dom:   UI + browser-API tests (jsdom, with test/setup.ts).
// - money: the pure money and FX domain (lib/money/**, lib/fx/**) in plain Node, so no browser
//          globals or DOM setup can leak into it.
// - scripts: operational scripts (scripts/**) in plain Node, every provider
//          mocked: no test touches the network.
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
            'lib/fx/**',
            'scripts/**',
            'test/db/**',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'money',
          environment: 'node',
          include: ['lib/money/**/*.test.ts', 'lib/fx/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'scripts',
          environment: 'node',
          include: ['scripts/**/*.test.ts'],
        },
      },
    ],
  },
})
