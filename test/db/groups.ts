import { randomUUID } from 'node:crypto'
import { rest, type ApiResult, type User } from './api'
import { pgError } from './ledger'
import { pool } from './pool'
import { addedMember, bool, obj, str, valid, type Infer } from '../body'

/**
 * Helpers for the group and member write tests (#16): the RPCs as a real
 * user, and a quick group built through them.
 */

export function rpc(
  user: User | null,
  name: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  return rest(user, `rpc/${name}`, { method: 'POST', body })
}

export const isCreateResult = obj({
  group_id: str,
  member_id: str,
  replayed: bool,
  ledger_revision: str,
})
export type CreateResult = Infer<typeof isCreateResult>

export type MemberResult = {
  group_id: string
  member_id: string
  restored?: boolean
  replayed: boolean
  ledger_revision: string
}

export function createArgs(over: Record<string, unknown> = {}) {
  return {
    p_request_id: randomUUID(),
    p_name: 'Ski trip',
    p_description: 'Chamonix',
    p_currency: 'USD',
    p_owner_name: 'Me',
    p_avatar_color: '#6366F1',
    ...over,
  }
}

/** Create a group as `user` and return its ids. */
export async function newGroup(
  user: User,
  over: Record<string, unknown> = {},
): Promise<CreateResult> {
  const res = await rpc(user, 'create_group', createArgs(over))
  if (res.status !== 200) {
    throw new Error(`create_group: HTTP ${res.status} ${pgError(res).message}`)
  }
  return valid('newGroup', res.body, isCreateResult)
}

/** Add a member by name as the owner and return its id. */
export async function addMember(
  user: User,
  groupId: string,
  name: string,
): Promise<string> {
  const res = await rpc(user, 'add_member', {
    p_group_id: groupId,
    p_request_id: randomUUID(),
    p_name: name,
    p_avatar_color: '#F59E0B',
  })
  if (res.status !== 200) {
    throw new Error(`add_member: HTTP ${res.status} ${pgError(res).message}`)
  }
  return valid('addMember', res.body, addedMember).member_id
}

export async function revision(groupId: string): Promise<string> {
  const { rows } = await pool.query<{ r: string }>(
    `select ledger_revision::text as r from public.groups where id = $1`,
    [groupId],
  )
  return rows[0]!.r
}

export async function memberRow(id: string) {
  const { rows } = await pool.query<{
    display_name: string
    avatar_color: string
    removed_at: Date | null
    user_id: string | null
    sort_order: number
  }>(
    `select display_name, avatar_color, removed_at, user_id, sort_order
       from public.members where id = $1`,
    [id],
  )
  return rows[0]
}

export function expectError(
  res: { status: number; body: unknown },
  code: string,
  message: string,
) {
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect(pgError(res)).toMatchObject({ code, message })
}
