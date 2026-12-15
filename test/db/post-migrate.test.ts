// supabase/checks/post-migrate.sql, the read-only check db-push.sh runs
// after every hosted migration: it passes on a correctly migrated stack,
// and it fails when what it guards is broken (each break is made inside a
// transaction that is rolled back).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pool } from './pool'

const file = readFileSync(
  fileURLToPath(
    new URL('../../supabase/checks/post-migrate.sql', import.meta.url),
  ),
  'utf8',
)

describe('post-migrate checks', () => {
  it('pass on the migrated stack and print one OK line', async () => {
    // Several statements: pg sends them as one simple query.
    const results = (await pool.query(file)) as unknown as {
      command: string
      rows: { result?: string }[]
    }[]
    const select = results.find((r) => r.command === 'SELECT')
    expect(select?.rows).toEqual([{ result: 'post-migrate checks: OK' }])
  })

  // The file without its own begin/rollback, to run inside a transaction
  // that first breaks something.
  const body = file
    .replace(/^begin read only;$/m, '')
    .replace(/^rollback;$/m, '')

  it.each([
    [
      'a grant to anon',
      'grant execute on function money.convert(bigint, numeric, numeric, text, text) to anon',
      /anon has a privilege/,
    ],
    [
      'type usage for public',
      'grant usage on type money.allocation_part to public',
      /public has a privilege/,
    ],
    [
      'a volatile function',
      'alter function money.minor_units(text) volatile',
      /not immutable/,
    ],
    [
      'a missing function',
      'drop function money.require_integer(numeric) cascade',
      /functions are/,
    ],
    [
      'convert returning NULL',
      `create or replace function money.convert(
         amount_minor bigint, rate_num numeric, rate_den numeric,
         from_currency text, to_currency text)
       returns bigint language sql immutable security invoker
       set search_path = '' as $$ select null::bigint $$`,
      /half-even/,
    ],
    [
      'round() instead of half-even',
      `create or replace function money.round_half_even(num numeric, den numeric)
       returns numeric language sql immutable security invoker
       set search_path = '' as $$ select round(num / den) $$`,
      /half-even/,
    ],
  ])('fail on %s', async (_, breakIt, message) => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(breakIt)
      await expect(client.query(body)).rejects.toThrow(message)
    } finally {
      await client.query('rollback')
      client.release()
    }
  })
})
