import pg from 'pg'
import { assertLocalDbUrl } from '../../test/db/local-url'

/**
 * Whether the local stack has #11's write RPCs. The edit specs run once
 * the migration (L1's DB PR) is in, and skip before it, so this UI can
 * merge in either order without a red CI.
 */
export async function hasEditRpcs(): Promise<boolean> {
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  })
  await client.connect()
  try {
    const { rows } = await client.query<{ n: string }>(
      `select count(*)::text as n from pg_proc p
         join pg_namespace s on s.oid = p.pronamespace
        where s.nspname = 'public'
          and p.proname in ('update_expense', 'delete_expense', 'delete_settlement')`,
    )
    return rows[0]?.n === '3'
  } finally {
    await client.end()
  }
}
