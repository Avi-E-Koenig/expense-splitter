'use server'

import { revalidatePath } from 'next/cache'
import { isRetryable } from '@/lib/auth/forms'
import { categoryOutcomeOfError } from '@/lib/groups/categories'
import { manageOutcomeOfError, type ManageOutcome } from '@/lib/groups/manage'
import { createActionClient } from '@/lib/supabase/server'

/**
 * Group, member and category management (#16, #14, #19), and leaving a
 * group (#117): one server action per RPC, each one
 * call as the signed-in user. Ownership, limits and names are the
 * database's to check (docs/ledger-writes.md, "Groups and members");
 * `expectedUserId` only guards against a stale page signed in as someone
 * else since.
 *
 * Never throws to the client: a thrown error or a 5xx is "unknown" (it
 * may have committed), and the form retries it under the same request id.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const REVISION = /^\d+$/

export interface ManageResult {
  group_id: string
  member_id?: string
  /** add_member: true when the name restored a removed member. */
  restored?: boolean
  /** set_member_email (#19): whether an email now waits for its account. */
  invite_pending?: boolean
  /** create_category, delete_category. */
  category_id?: string
  /** delete_category: how many expenses moved to Other (decimal string). */
  moved_count?: string
  replayed: boolean
  ledger_revision: string
}

export interface CreateGroupArgs {
  p_request_id: string
  p_name: string
  p_description: string | null
  p_currency: string
  p_owner_name: string
  p_avatar_color: string
}
export interface UpdateGroupArgs {
  p_group_id: string
  p_request_id: string
  p_name: string
  p_description: string | null
  p_currency: string
}
export interface DeleteGroupArgs {
  p_group_id: string
  p_request_id: string
  p_expected_revision: string
}
/** #117: the revision the leave confirm showed (it names the balance). */
export interface LeaveGroupArgs {
  p_group_id: string
  p_request_id: string
  p_expected_revision: string
}
export interface AddMemberArgs {
  p_group_id: string
  p_request_id: string
  p_name: string
  p_avatar_color: string
  /** #19: null adds by name only (and hashes as before the email existed). */
  p_email: string | null
}
export interface MemberArgs {
  p_group_id: string
  p_request_id: string
  p_member_id: string
}
export interface RenameMemberArgs extends MemberArgs {
  p_name: string
}
/** #19: null removes the email (cancels the invite). */
export interface SetMemberEmailArgs extends MemberArgs {
  p_email: string | null
}

export interface CreateCategoryArgs {
  p_group_id: string
  p_request_id: string
  p_name: string
  p_icon: string
}
export interface DeleteCategoryArgs {
  p_group_id: string
  p_request_id: string
  p_category_id: string
  p_expected_revision: string
}

type Shape = Record<string, 'uuid' | 'text' | 'text?' | 'revision'>

const SHAPES = {
  create_group: {
    p_request_id: 'uuid',
    p_name: 'text',
    p_description: 'text?',
    p_currency: 'text',
    p_owner_name: 'text',
    p_avatar_color: 'text',
  },
  update_group: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_name: 'text',
    p_description: 'text?',
    p_currency: 'text',
  },
  delete_group: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_expected_revision: 'revision',
  },
  leave_group: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_expected_revision: 'revision',
  },
  add_member: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_name: 'text',
    p_avatar_color: 'text',
    p_email: 'text?',
  },
  restore_member: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_member_id: 'uuid',
  },
  rename_member: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_member_id: 'uuid',
    p_name: 'text',
  },
  remove_member: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_member_id: 'uuid',
  },
  set_member_email: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_member_id: 'uuid',
    p_email: 'text?',
  },
  create_category: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_name: 'text',
    p_icon: 'text',
  },
  delete_category: {
    p_group_id: 'uuid',
    p_request_id: 'uuid',
    p_category_id: 'uuid',
    p_expected_revision: 'revision',
  },
} satisfies Record<string, Shape>

type Rpc = keyof typeof SHAPES

// Runtime checks: an action's arguments come from the network, whatever
// the TS types say. The RPC re-validates the values themselves; this
// only refuses the wrong shape (and text past a sane bound) early.
function fits(shape: Shape, v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const a = v as Record<string, unknown>
  if (Object.keys(a).length !== Object.keys(shape).length) return false
  return Object.entries(shape).every(([key, kind]) => {
    const x = a[key]
    if (kind === 'text?' && x === null) return true
    if (typeof x !== 'string') return false
    if (kind === 'uuid') return UUID.test(x)
    if (kind === 'revision') return REVISION.test(x)
    return x.length <= 2000
  })
}

function isResult(rpc: Rpc, v: unknown): v is ManageResult {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  const memberOp =
    rpc.endsWith('_member') ||
    rpc === 'create_group' ||
    rpc === 'set_member_email' ||
    rpc === 'leave_group'
  const categoryOp = rpc.endsWith('_category')
  return (
    typeof r.group_id === 'string' &&
    UUID.test(r.group_id) &&
    typeof r.replayed === 'boolean' &&
    typeof r.ledger_revision === 'string' &&
    REVISION.test(r.ledger_revision) &&
    (!memberOp ||
      (typeof r.member_id === 'string' && UUID.test(r.member_id))) &&
    (!categoryOp ||
      (typeof r.category_id === 'string' && UUID.test(r.category_id))) &&
    (rpc !== 'set_member_email' || typeof r.invite_pending === 'boolean') &&
    (rpc !== 'delete_category' ||
      (typeof r.moved_count === 'string' && REVISION.test(r.moved_count)))
  )
}

async function run(
  rpc: Rpc,
  expectedUserId: unknown,
  args: unknown,
): Promise<ManageOutcome<ManageResult>> {
  if (typeof expectedUserId !== 'string' || !fits(SHAPES[rpc], args)) {
    return {
      status: 'rejected',
      code: 'BAD_REQUEST',
      message: "That change couldn't be saved. Reload and try again.",
    }
  }
  try {
    const supabase = await createActionClient()
    const { data: claims, error: claimsError } = await supabase.auth.getClaims()
    // Auth unreachable or rate-limiting says nothing about the session:
    // unknown, so the form keeps its request for the retry.
    if (claimsError && isRetryable(claimsError)) return { status: 'unknown' }
    const userId = claims?.claims?.sub
    if (typeof userId !== 'string') {
      return manageOutcomeOfError({ message: 'NOT_AUTHENTICATED' }, 401)
    }
    if (userId !== expectedUserId) {
      return manageOutcomeOfError({ message: 'SESSION_CHANGED' }, 409)
    }
    const { data, error, status } = await supabase.rpc(rpc, args as never)
    const categoryOp = rpc.endsWith('_category')
    if (error) {
      return categoryOp
        ? categoryOutcomeOfError(error, status)
        : manageOutcomeOfError(error, status)
    }
    // The category RPCs don't echo the group; the call named it.
    const result =
      categoryOp && data && typeof data === 'object'
        ? { ...data, group_id: (args as { p_group_id: string }).p_group_id }
        : data
    if (!isResult(rpc, result)) return { status: 'unknown' }
    // The group's pages and the shared layout (the sidebar's names).
    if (rpc !== 'create_group') {
      revalidatePath(`/groups/${result.group_id}`, 'layout')
    }
    revalidatePath('/groups', 'layout')
    return { status: 'saved', result }
  } catch {
    return { status: 'unknown' }
  }
}

export async function createGroupAction(
  expectedUserId: string,
  args: CreateGroupArgs,
) {
  return run('create_group', expectedUserId, args)
}

export async function updateGroupAction(
  expectedUserId: string,
  args: UpdateGroupArgs,
) {
  return run('update_group', expectedUserId, args)
}

export async function deleteGroupAction(
  expectedUserId: string,
  args: DeleteGroupArgs,
) {
  return run('delete_group', expectedUserId, args)
}

export async function leaveGroupAction(
  expectedUserId: string,
  args: LeaveGroupArgs,
) {
  return run('leave_group', expectedUserId, args)
}

export async function addMemberAction(
  expectedUserId: string,
  args: AddMemberArgs,
) {
  return run('add_member', expectedUserId, args)
}

export async function restoreMemberAction(
  expectedUserId: string,
  args: MemberArgs,
) {
  return run('restore_member', expectedUserId, args)
}

export async function renameMemberAction(
  expectedUserId: string,
  args: RenameMemberArgs,
) {
  return run('rename_member', expectedUserId, args)
}

export async function removeMemberAction(
  expectedUserId: string,
  args: MemberArgs,
) {
  return run('remove_member', expectedUserId, args)
}

export async function setMemberEmailAction(
  expectedUserId: string,
  args: SetMemberEmailArgs,
) {
  return run('set_member_email', expectedUserId, args)
}

export async function createCategoryAction(
  expectedUserId: string,
  args: CreateCategoryArgs,
) {
  return run('create_category', expectedUserId, args)
}

export async function deleteCategoryAction(
  expectedUserId: string,
  args: DeleteCategoryArgs,
) {
  return run('delete_category', expectedUserId, args)
}
