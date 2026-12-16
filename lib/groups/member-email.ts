/**
 * Members by email (#19): the RPC contract's types and the client-side
 * email check. docs/members-email.md is the contract; the migration (L1)
 * implements it. The DB normalizes the same way (lower(trim_ws(x))) and
 * is the authority: this check only lets a form answer before it sends.
 */

/** members.email's length check (core_schema). */
export const MEMBER_EMAIL_MAX = 320

/**
 * The normalized address, or null when it fails the shape check the RPCs
 * apply (EMAIL_INVALID): 1–320 characters after trimming, one `@`, a
 * non-empty local part and domain, no whitespace. Not RFC 5322: a wrong
 * but well-formed address simply never links.
 */
export function normalizeMemberEmail(input: string): string | null {
  // String.prototype.trim strips exactly what the DB's trim_ws strips.
  const email = input.trim().toLowerCase()
  if (email.length < 1 || email.length > MEMBER_EMAIL_MAX) return null
  return /^[^\s@]+@[^\s@]+$/.test(email) ? email : null
}

/** add_member, with #19's optional email (omitted or null: name only). */
export interface AddMemberWithEmailArgs {
  p_group_id: string
  p_request_id: string
  p_name: string
  p_avatar_color: string
  p_email?: string | null
}

/** set_member_email: null removes the email (cancels the invite). */
export interface SetMemberEmailArgs {
  p_group_id: string
  p_request_id: string
  p_member_id: string
  p_email: string | null
}

export interface SetMemberEmailResult {
  group_id: string
  member_id: string
  invite_pending: boolean
  replayed: boolean
  /** Decimal string (docs/ledger-writes.md rule 7). */
  ledger_revision: string
}

/** One row of claim_member_links(): a group the caller was just linked into. */
export interface ClaimedLink {
  group_id: string
  group_name: string
  member_id: string
}

/**
 * The refusals #19's RPCs add. Each settles its request. They join
 * RPC_REFUSALS (lib/groups/manage.ts) with the migration, whose test keeps
 * that list in step with what the migrations raise.
 */
export const MEMBER_EMAIL_REFUSALS = [
  'EMAIL_INVALID',
  'DUPLICATE_EMAIL',
  'MEMBER_LINKED',
  'MEMBER_ACCOUNT_DELETED',
  'ANONYMOUS_USER',
] as const

export type MemberEmailRefusal = (typeof MEMBER_EMAIL_REFUSALS)[number]
