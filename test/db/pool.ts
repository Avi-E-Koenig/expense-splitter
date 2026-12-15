import pg from 'pg'

/**
 * The one connection pool for a DB test file. DB_URL comes from the
 * environment (scripts/test-db.sh reads it from `supabase status`), so no
 * credentials live in the repo. Closed by test/db/setup.ts after the file.
 */
const url = process.env.DB_URL
if (!url) {
  throw new Error(
    'DB_URL is not set: run `npm run test:db`, which reads it from `supabase status`',
  )
}

export const pool = new pg.Pool({ connectionString: url, max: 4 })
