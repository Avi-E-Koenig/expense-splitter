/**
 * Group and member management (#16): the RPCs' limits, the avatar
 * swatches, and their refusals → what a form shows. The RPCs raise their
 * error code as the message (supabase/migrations/*_group_writes.sql);
 * `details` carries a member id (RESTORE_REQUIRES_ID), a net
 * (BALANCE_NOT_ZERO) or the current revision (STALE_REVISION).
 *
 * As for expenses (lib/expenses/outcome.ts), only a definite refusal is
 * "rejected"; anything else is "unknown" and is retried under the same
 * request id, which the receipts replay.
 */

import { unansweredStatus } from '@/lib/auth/unanswered'

/** clean_name and the description check in the RPCs. */
export const LIMITS = { groupName: 100, memberName: 80, description: 500 }

/**
 * Avatar colours, each with a name: the colour is decoration beside the
 * member's name, never the only way to tell members apart, and the picker
 * announces the name. `#RRGGBB` upper case, as clean_avatar stores it.
 */
export const SWATCHES = [
  { name: 'Indigo', hex: '#6366F1' },
  { name: 'Teal', hex: '#14B8A6' },
  { name: 'Amber', hex: '#F59E0B' },
  { name: 'Pink', hex: '#EC4899' },
  { name: 'Violet', hex: '#8B5CF6' },
  { name: 'Orange', hex: '#F97316' },
  { name: 'Cyan', hex: '#06B6D4' },
  { name: 'Red', hex: '#EF4444' },
] as const

/** The first swatch no active member uses yet, so a new one stands out. */
export function nextSwatch(used: readonly string[]): string {
  const taken = new Set(used.map((c) => c.toUpperCase()))
  return (SWATCHES.find((s) => !taken.has(s.hex)) ?? SWATCHES[0]).hex
}

export type ManageField =
  'name' | 'description' | 'currency' | 'color' | 'icon' | 'email'

export interface RpcError {
  code?: string
  message?: string
  details?: string | null
}

export type ManageOutcome<T> =
  | { status: 'saved'; result: T }
  | {
      status: 'rejected'
      code: string
      message: string
      field?: ManageField
      /** RESTORE_REQUIRES_ID: the removed member's id, to restore by id. */
      memberId?: string
    }
  | { status: 'unknown' }

export type Rejection = Extract<ManageOutcome<unknown>, { status: 'rejected' }>

const MESSAGES: Record<string, { message: string; field?: ManageField }> = {
  NOT_AUTHENTICATED: { message: 'Your session ended. Sign in again.' },
  SESSION_CHANGED: {
    message:
      'You signed in as someone else in another tab. Reload to continue as them.',
  },
  NOT_OWNER: { message: 'Only the group’s owner can change this.' },
  NOT_A_MEMBER: { message: "You're no longer a member of this group." },
  NAME_INVALID: { field: 'name', message: 'Enter a name.' },
  DESCRIPTION_INVALID: {
    field: 'description',
    message: `Keep the description to ${LIMITS.description} characters.`,
  },
  UNSUPPORTED_CURRENCY: {
    field: 'currency',
    message: 'Choose a supported currency.',
  },
  CURRENCY_LOCKED: {
    field: 'currency',
    message:
      "The currency can't change once the group has expenses or payments.",
  },
  AVATAR_INVALID: { field: 'color', message: 'Choose a colour.' },
  GROUP_LIMIT: {
    message: 'You already own 20 groups, the most allowed. Delete one first.',
  },
  MEMBER_LIMIT: {
    message:
      'This group has 20 members, removed ones included: the most allowed.',
  },
  DUPLICATE_NAME: {
    field: 'name',
    message: 'Someone in this group already has that name.',
  },
  MEMBER_NOT_FOUND: {
    message: 'That member is no longer in the group. Reload to see changes.',
  },
  MEMBER_NOT_REMOVED: { message: 'That member is already in the group.' },
  OWNER_MEMBER: { message: "The group's owner can't be removed." },
  GROUP_NOT_SETTLED: {
    message: 'Everyone has to be settled up before the group can be deleted.',
  },
  STALE_REVISION: {
    message:
      'The group changed since you opened this. Check the latest, then try again.',
  },
  INVALID_REVISION: {
    message: 'The group changed since you opened this. Reload and try again.',
  },
  IDEMPOTENCY_CONFLICT: {
    message: 'This clashed with an earlier change. Reload before trying again.',
  },
  NULL_INPUT: {
    message: 'Something was missing. Check the form and try again.',
  },
  // #19, members by email (docs/members-email.md).
  EMAIL_INVALID: {
    field: 'email',
    message: 'Enter an email address like name@example.com.',
  },
  DUPLICATE_EMAIL: {
    field: 'email',
    message: 'Someone in this group already has that email.',
  },
  MEMBER_LINKED: {
    message: 'That member is already linked to an account. Reload to see it.',
  },
  MEMBER_ACCOUNT_DELETED: {
    message: 'That member’s account was deleted, so it can’t take an email.',
  },
  MEMBER_REMOVED: {
    message: 'Restore this member first, then add their email.',
  },
  ANONYMOUS_USER: {
    message: 'Sign up to add members by email.',
  },
  // #117, leave a group.
  OWNER_CANNOT_LEAVE: { message: 'The group’s owner can’t leave it.' },
}

/**
 * The refusals the group-write RPCs raise themselves
 * (supabase/migrations/20261215200005_group_writes.sql), less
 * NOT_AUTHENTICATED (a session problem, not an answer about the request).
 * Each one settles a request: input checks are deterministic on the same
 * arguments (had an earlier send committed, it passed them), limits and
 * state checks run after the receipt lookup (a committed request would
 * have been replayed instead), and IDEMPOTENCY_CONFLICT means an earlier
 * send did commit. The test keeps this list in step with the migration.
 */
export const RPC_REFUSALS = new Set([
  'NULL_INPUT',
  'NAME_INVALID',
  'DESCRIPTION_INVALID',
  'UNSUPPORTED_CURRENCY',
  'AVATAR_INVALID',
  'INVALID_REVISION',
  'NOT_OWNER',
  'NOT_A_MEMBER',
  'GROUP_LIMIT',
  'MEMBER_LIMIT',
  'DUPLICATE_NAME',
  'RESTORE_REQUIRES_ID',
  'MEMBER_NOT_FOUND',
  'MEMBER_NOT_REMOVED',
  'OWNER_MEMBER',
  'BALANCE_NOT_ZERO',
  'GROUP_NOT_SETTLED',
  'STALE_REVISION',
  'CURRENCY_LOCKED',
  'IDEMPOTENCY_CONFLICT',
  // #19 (20261215200012_members_email.sql).
  'EMAIL_INVALID',
  'DUPLICATE_EMAIL',
  'MEMBER_LINKED',
  'MEMBER_ACCOUNT_DELETED',
  'MEMBER_REMOVED',
  'ANONYMOUS_USER',
  // #117 (20261217120000_leave_group.sql).
  'OWNER_CANNOT_LEAVE',
])

/**
 * The same, for the category RPCs (20261215200007_category_writes.sql,
 * #14): what they raise, plus NAME_INVALID (clean_name), NOT_A_MEMBER
 * (authorize_group) and IDEMPOTENCY_CONFLICT (group_receipt). The test keeps it in step.
 */
export const CATEGORY_REFUSALS = new Set([
  'NULL_INPUT',
  'NAME_INVALID',
  'ICON_INVALID',
  'INVALID_REVISION',
  'NOT_A_MEMBER',
  'DUPLICATE_NAME',
  'CATEGORY_LIMIT',
  'CATEGORY_NOT_FOUND',
  'STALE_REVISION',
  'IDEMPOTENCY_CONFLICT',
])

/**
 * Whether an outcome settles the request it answered, so its id may be
 * dropped: a save, or a refusal on the allow-list above. Anything else
 * (a PostgREST 401 "JWT expired", no session, another user, a malformed
 * call, any unrecognised text) says nothing about an earlier unconfirmed
 * send: the id is kept, so the next retry replays rather than duplicates.
 */
export function settlesRequest(outcome: ManageOutcome<unknown>): boolean {
  if (outcome.status === 'saved') return true
  if (outcome.status === 'unknown') return false
  return RPC_REFUSALS.has(outcome.code) || CATEGORY_REFUSALS.has(outcome.code)
}

/**
 * The outcome of a failed RPC call. `status` is the HTTP status (0 when
 * there was no response).
 */
export function manageOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
): Rejection | { status: 'unknown' } {
  // No answer, a server fault, a timeout or a rate limit: it may have
  // committed (or may yet be retried), never a refusal.
  if (status === 0 || unansweredStatus(status) || !error) {
    return { status: 'unknown' }
  }
  const code = error.message ?? ''
  if (code === 'RESTORE_REQUIRES_ID') {
    const id = error.details ?? ''
    return {
      status: 'rejected',
      code,
      field: 'name',
      message:
        'A removed member who has an account has that name. Restore them instead, or use another name.',
      ...(/^[0-9a-f-]{36}$/.test(id) && { memberId: id }),
    }
  }
  if (code === 'BALANCE_NOT_ZERO') {
    return {
      status: 'rejected',
      code,
      message:
        'Their balance isn’t zero any more. Settle up first, then remove them.',
    }
  }
  const known = MESSAGES[code]
  if (known) return { status: 'rejected', code, ...known }
  if (status >= 400 && status < 500) {
    return {
      status: 'rejected',
      code: code || `HTTP_${status}`,
      message: "That change couldn't be saved. Check it and try again.",
    }
  }
  return { status: 'unknown' }
}
