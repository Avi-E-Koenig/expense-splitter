import pg from 'pg'
import { assertLocalDbUrl } from './local-url'

/**
 * The one connection pool for a DB test file. DB_URL comes from the
 * environment (scripts/test-db.sh reads it from `supabase status`), so no
 * credentials live in the repo; a non-local URL is refused (local-url.ts).
 * Timeouts keep a hung stack from hanging CI. Closed by test/db/setup.ts
 * after the file.
 */
export const pool = new pg.Pool({
  connectionString: assertLocalDbUrl(process.env.DB_URL),
  max: 4,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
  query_timeout: 20_000,
})
