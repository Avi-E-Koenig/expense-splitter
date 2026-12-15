import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Database tests (test/db/**): they need a running local Supabase stack, so
// they stay out of `npm test`. Run them with `npm run test:db`
// (scripts/test-db.sh), which finds the stack's DB_URL.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./', import.meta.url)) },
  },
  test: {
    name: 'db',
    globals: true,
    environment: 'node',
    include: ['test/db/**/*.test.ts'],
    setupFiles: ['./test/db/setup.ts'],
    testTimeout: 120_000,
  },
})
