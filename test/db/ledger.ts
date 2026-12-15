import { randomUUID } from 'node:crypto'
import { rest, rows, seedGuest, type ApiResult, type User } from './api'
import { pool } from './pool'

/**
 * Helpers for the ledger write tests (save_expense, get_group_snapshot):
 * the RPC calls as a real user, a seeded group's facts, and a cheap
 * "what did the ledger look like" probe read as the owner.
 */

export type SaveArgs = {
  p_group_id: string | null
  p_request_id: string | null
  p_amount_minor: string | null
  p_currency: string | null
  p_payer_member_id: string | null
  p_participant_ids: (string | null)[] | null
  p_occurred_on: string | null
  p_category_id: string | null
  p_description: string | null
  p_notes?: string | null
}

export type SaveResult = {
  expense_id: string
  replayed: boolean
  ledger_revision: string
  currency: string
  amount_minor: string
  group_amount_minor: string
  shares: { member_id: string; share_minor: string; owed_minor: string }[]
}

export function saveExpense(
  user: User | null,
  args: SaveArgs | Record<string, unknown>,
): Promise<ApiResult> {
  return rest(user, 'rpc/save_expense', { method: 'POST', body: args })
}

export function snapshot(user: User | null, groupId: string) {
  return rest(user, 'rpc/get_group_snapshot', {
    method: 'POST',
    body: { p_group_id: groupId },
  })
}

/** The Postgres error a failed RPC returned: code + message. */
export function pgError(res: ApiResult): { code?: string; message?: string } {
  return res.body as { code?: string; message?: string }
}

export type Member = { id: string; user_id: string | null; sort_order: number }

export type Fixture = {
  user: User
  groupId: string
  currency: string
  members: Member[]
  /** The user's own member row (members[0] in a seeded group). */
  me: Member
}

/** Seed a guest and pick their group by FM sample id. */
export async function seededGroup(
  user: User,
  sample: string,
): Promise<Fixture> {
  const res = await seedGuest(user)
  if (res.status !== 200) throw new Error(`seed_guest: HTTP ${res.status}`)
  const groups = await rows<{ id: string; default_currency: string }>(
    user,
    `groups?select=id,default_currency&sample_id=eq.${sample}`,
  )
  const g = groups[0]
  if (!g) throw new Error(`no seeded group ${sample}`)
  const members = await rows<Member>(
    user,
    `members?select=id,user_id,sort_order&group_id=eq.${g.id}&removed_at=is.null&order=sort_order`,
  )
  const me = members.find((m) => m.user_id === user.id)
  if (!me) throw new Error('the guest is not a member of their group')
  return { user, groupId: g.id, currency: g.default_currency, members, me }
}

let predefined: string | undefined
/** The predefined "Other" category. */
export async function otherCategory(): Promise<string> {
  predefined ??= (
    await pool.query<{ id: string }>(
      `select id from public.categories where group_id is null and name = 'Other'`,
    )
  ).rows[0]!.id
  return predefined
}

/** A valid request for the fixture: 100.00 split equally among everyone. */
export async function validArgs(
  f: Fixture,
  over: Partial<SaveArgs> = {},
): Promise<SaveArgs> {
  return {
    p_group_id: f.groupId,
    p_request_id: randomUUID(),
    p_amount_minor: '10000',
    p_currency: f.currency,
    p_payer_member_id: f.me.id,
    p_participant_ids: f.members.map((m) => m.id),
    p_occurred_on: new Date().toISOString().slice(0, 10),
    p_category_id: await otherCategory(),
    p_description: 'Dinner',
    p_notes: null,
    ...over,
  }
}

export type LedgerState = {
  expenses: number
  splits: number
  receipts: number
  revision: string
}

/** Row counts and the revision for one group, read as the owner. */
export async function ledgerState(groupId: string): Promise<LedgerState> {
  const { rows: r } = await pool.query<LedgerState>(
    `select (select count(*)::int from public.expenses where group_id = $1) as expenses,
            (select count(*)::int from public.expense_splits where group_id = $1) as splits,
            (select count(*)::int from public.ledger_receipts where group_id = $1) as receipts,
            (select ledger_revision::text from public.groups where id = $1) as revision`,
    [groupId],
  )
  return r[0]!
}

/**
 * A transaction on its own connection, as `user` the way PostgREST runs a
 * request (role authenticated, the JWT claims in request.jwt.claims), left
 * open so a test can interleave two of them. Call done() to end it.
 */
export async function userTransaction(user: User) {
  const client = await pool.connect()
  await client.query('begin')
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: user.id,
      role: 'authenticated',
      is_anonymous: user.anonymous,
    }),
  ])
  await client.query('set local role authenticated')
  return {
    save: async (args: SaveArgs) =>
      (
        await client.query<{ r: SaveResult }>(
          `select public.save_expense($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r`,
          [
            args.p_group_id,
            args.p_request_id,
            args.p_amount_minor,
            args.p_currency,
            args.p_payer_member_id,
            args.p_participant_ids,
            args.p_occurred_on,
            args.p_category_id,
            args.p_description,
            args.p_notes ?? null,
          ],
        )
      ).rows[0]!.r,
    done: async (how: 'commit' | 'rollback') => {
      try {
        await client.query(how)
      } finally {
        client.release()
      }
    },
  }
}

/** Whether a promise is still pending after `ms`. */
export async function stillPending(p: Promise<unknown>, ms = 300) {
  const marker = Symbol('pending')
  const winner = await Promise.race([
    p.then(
      () => null,
      () => null,
    ),
    new Promise((r) => setTimeout(() => r(marker), ms)),
  ])
  return winner === marker
}
