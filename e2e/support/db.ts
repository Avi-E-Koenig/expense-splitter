import pg from 'pg'
import { assertLocalDbUrl } from '../../test/db/local-url'

/**
 * One query on the local stack's database. DB_URL comes from `supabase
 * status` (CI's stack job exports it); anything but a local stack is
 * refused before connecting (test/db/local-url.ts).
 */
async function query<T extends pg.QueryResultRow>(
  sql: string,
  args: unknown[],
) {
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  })
  await client.connect()
  try {
    return (await client.query<T>(sql, args)).rows
  } finally {
    await client.end()
  }
}

/** How many groups and seed markers one user has: scoped, so parallel specs can't skew it. */
export async function seedRowsOf(userId: string) {
  const [row] = await query<{ groups: number; seeds: number }>(
    `select
       (select count(*)::int from public.groups where owner_id = $1) as groups,
       (select count(*)::int from public.guest_seeds where user_id = $1) as seeds`,
    [userId],
  )
  return row
}
