import { randomUUID } from 'node:crypto'
import { rest, rows, seedGuest, type ApiResult, type User } from './api'
import { pool } from './pool'
import { arrayOf, bool, nullable, num, obj, str, type Infer } from '../body'

/**
 * Helpers for the ledger write tests (save_expense, record_settlement,
 * get_group_snapshot):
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

export const isSaveResult = obj({
  expense_id: str,
  replayed: bool,
  ledger_revision: str,
  currency: str,
  amount_minor: str,
  group_amount_minor: str,
  shares: arrayOf(obj({ member_id: str, share_minor: str, owed_minor: str })),
})
export type SaveResult = Infer<typeof isSaveResult>

export function saveExpense(
  user: User | null,
  args: SaveArgs | Record<string, unknown>,
): Promise<ApiResult> {
  return rest(user, 'rpc/save_expense', { method: 'POST', body: args })
}

export type SettleArgs = {
  p_group_id: string | null
  p_request_id: string | null
  p_from_member: string | null
  p_to_member: string | null
  p_amount_minor: string | null
  p_currency: string | null
  p_occurred_on: string | null
  p_note?: string | null
}

export type SettleResult = {
  settlement_id: string
  replayed: boolean
  ledger_revision: string
  currency: string
  amount_minor: string
  group_amount_minor: string
  from_member: string
  to_member: string
  from_net_minor: string
  to_net_minor: string
  remaining_minor: string
}

export function recordSettlement(
  user: User | null,
  args: SettleArgs | Record<string, unknown>,
): Promise<ApiResult> {
  return rest(user, 'rpc/record_settlement', { method: 'POST', body: args })
}

/** Every member's net in one group, read as the owner: member id → net. */
export async function nets(groupId: string): Promise<Map<string, bigint>> {
  const { rows: r } = await pool.query<{ member_id: string; net: string }>(
    `select member_id, net_minor::text as net from public.group_balances
      where group_id = $1`,
    [groupId],
  )
  return new Map(r.map((x) => [x.member_id, BigInt(x.net)]))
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

const isMember = obj({ id: str, user_id: nullable(str), sort_order: num })
export type Member = Infer<typeof isMember>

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
  const groups = await rows(
    user,
    `groups?select=id,default_currency&sample_id=eq.${sample}`,
    obj({ id: str, default_currency: str }),
  )
  const g = groups[0]
  if (!g) throw new Error(`no seeded group ${sample}`)
  const members = await rows(
    user,
    `members?select=id,user_id,sort_order&group_id=eq.${g.id}&removed_at=is.null&order=sort_order`,
    isMember,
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
  settlements: number
  splits: number
  receipts: number
  revision: string
}

/** Row counts and the revision for one group, read as the owner. */
export async function ledgerState(groupId: string): Promise<LedgerState> {
  const { rows: r } = await pool.query<LedgerState>(
    `select (select count(*)::int from public.expenses where group_id = $1) as expenses,
            (select count(*)::int from public.settlements where group_id = $1) as settlements,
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
  const pid = (
    await client.query<{ pid: number }>('select pg_backend_pid() as pid')
  ).rows[0]!.pid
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
    /** This transaction's backend, for pg_locks. */
    pid,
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
    query: <R extends object>(sql: string, params: unknown[] = []) =>
      client.query<R>(sql, params),
    settle: async (args: SettleArgs) =>
      (
        await client.query<{ r: SettleResult }>(
          `select public.record_settlement($1, $2, $3, $4, $5, $6, $7, $8) as r`,
          [
            args.p_group_id,
            args.p_request_id,
            args.p_from_member,
            args.p_to_member,
            args.p_amount_minor,
            args.p_currency,
            args.p_occurred_on,
            args.p_note ?? null,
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

/**
 * Wait until backend `pid` is blocked on an advisory lock (an ungranted
 * one in pg_locks: Postgres itself says it is waiting, not just slow).
 * True as soon as it is; false if it isn't within `ms`.
 */
export async function waitsOnAdvisoryLock(pid: number, ms = 5_000) {
  return waitsOnLock(pid, 'advisory', ms)
}

/**
 * The same for any lock type ('transactionid': waiting for another
 * transaction's uncommitted row, as a second insert of one key does).
 */
export async function waitsOnLock(pid: number, locktype: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const { rows } = await pool.query(
      `select 1 from pg_catalog.pg_locks
        where pid = $1 and locktype = $2 and not granted`,
      [pid, locktype],
    )
    if (rows.length > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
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
