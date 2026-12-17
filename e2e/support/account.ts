import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { assertLocalDbUrl } from '../../test/db/local-url'
import { assertLocalHttpOrigin } from '../../test/local-stack'
import {
  addedMember,
  createdGroup,
  unknownValue,
  valid,
  type Check,
} from '../../test/body'
import { readSession } from './auth'

/**
 * #28 helpers: act as a user through the real RPCs, and read what account
 * deletion left behind. Local stack only (both URLs are checked).
 */
type Cookie = { name: string; value: string }

export async function sql<T extends pg.QueryResultRow>(
  text: string,
  args: unknown[] = [],
) {
  const client = new pg.Client({
    connectionString: assertLocalDbUrl(process.env.DB_URL),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  })
  await client.connect()
  try {
    return (await client.query<T>(text, args)).rows
  } finally {
    await client.end()
  }
}

/** Whether L1's #28 migration is applied (the specs needing it skip until then). */
export async function hasDeletionRpc() {
  const [row] = await sql<{ ok: boolean }>(
    "select to_regprocedure('public.delete_account_data(text)') is not null as ok",
  )
  return row.ok
}

/** The signed-in user's id and an RPC client acting as them. */
export function actingAs(cookies: Cookie[]) {
  const stored = readSession(cookies)
  if (!stored) throw new Error('no session cookie')
  const token = stored.session.access_token as string
  const userId = JSON.parse(
    Buffer.from(token.split('.')[1], 'base64url').toString(),
  ).sub as string
  const client = createClient(
    assertLocalHttpOrigin(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      'NEXT_PUBLIC_SUPABASE_URL',
    ),
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    },
  )
  async function rpc<T>(
    name: string,
    args: Record<string, unknown>,
    shape: Check<T>,
  ) {
    const { data, error } = await client.rpc(name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return valid(name, data, shape)
  }
  return {
    userId,
    async createGroup(name: string, ownerName: string) {
      const r = await rpc(
        'create_group',
        {
          p_request_id: crypto.randomUUID(),
          p_name: name,
          p_description: null,
          p_currency: 'USD',
          p_owner_name: ownerName,
          p_avatar_color: '#3366CC',
        },
        createdGroup,
      )
      return { groupId: r.group_id, ownerMemberId: r.member_id }
    },
    async addMember(groupId: string, name: string) {
      const r = await rpc(
        'add_member',
        {
          p_group_id: groupId,
          p_request_id: crypto.randomUUID(),
          p_name: name,
          p_avatar_color: '#CC6633',
        },
        addedMember,
      )
      return r.member_id
    },
    /** An equal split, so the group is left unsettled. */
    async addExpense(groupId: string, payer: string, members: string[]) {
      const [category] = await sql<{ id: string }>(
        'select id from public.categories where group_id is null order by id limit 1',
      )
      await rpc(
        'save_expense',
        {
          p_group_id: groupId,
          p_request_id: crypto.randomUUID(),
          p_amount_minor: '1000',
          p_currency: 'USD',
          p_payer_member_id: payer,
          p_participant_ids: members,
          p_occurred_on: new Date().toISOString().slice(0, 10),
          p_category_id: category.id,
          p_description: 'Dinner',
        },
        unknownValue,
      )
    },
    /** A payment of `minor` cents, in USD. */
    async addSettlement(
      groupId: string,
      from: string,
      to: string,
      minor: string,
    ) {
      await rpc(
        'record_settlement',
        {
          p_group_id: groupId,
          p_request_id: crypto.randomUUID(),
          p_from_member: from,
          p_to_member: to,
          p_amount_minor: minor,
          p_currency: 'USD',
          p_occurred_on: new Date().toISOString().slice(0, 10),
          p_note: null,
        },
        unknownValue,
      )
    },
  }
}

/** Backdates this session's sign-in (amr) by an hour; a refresh then carries it. */
export async function ageSignIn(cookies: Cookie[]) {
  const stored = readSession(cookies)
  if (!stored) throw new Error('no session cookie')
  const { session_id } = JSON.parse(
    Buffer.from(
      stored.session.access_token.split('.')[1],
      'base64url',
    ).toString(),
  ) as { session_id: string }
  const rows = await sql(
    `update auth.mfa_amr_claims
        set created_at = now() - interval '1 hour',
            updated_at = now() - interval '1 hour'
      where session_id = $1 returning id`,
    [session_id],
  )
  if (rows.length === 0) throw new Error('no amr claim for the session')
}
