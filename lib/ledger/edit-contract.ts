/**
 * The #11 write contract: update_expense, delete_expense, delete_settlement
 * and the snapshot's expenses[].version. The ONE place their wire shapes
 * live, so a change agreed with the DB side (L1's migration, review) is an
 * edit here and nowhere else.
 *
 * As with save_expense: the RPC raises its error code as the message, all
 * amounts and the revision cross as decimal strings, and a request id
 * makes each call idempotent (a replay returns the stored result before
 * any version or existence check).
 */
import {
  outcomeOfError,
  UNRECOGNISED_REFUSAL,
  type RpcError,
} from '@/lib/expenses/outcome'
import type {
  SaveExpenseArgs,
  SavedExpense,
  SaveOutcome,
} from '@/lib/expenses/types'

// ------------------------------------------------------------------ args

/** update_expense: save_expense's inputs plus which expense, at which version. */
export type UpdateExpenseArgs = SaveExpenseArgs & {
  p_expense_id: string
  p_expected_version: number
}

export interface DeleteExpenseArgs {
  p_group_id: string
  p_expense_id: string
  p_expected_version: number
  p_request_id: string
}

export interface DeleteSettlementArgs {
  p_group_id: string
  p_settlement_id: string
  p_request_id: string
}

export const RPC = {
  updateExpense: 'update_expense',
  deleteExpense: 'delete_expense',
  deleteSettlement: 'delete_settlement',
} as const

// --------------------------------------------------------------- results

/** save_expense's result plus the expense's new version. */
export type UpdatedExpense = SavedExpense & { version: number }

export interface DeletedExpense {
  expense_id: string
  replayed: boolean
  ledger_revision: string
}

export interface DeletedSettlement {
  settlement_id: string
  replayed: boolean
  ledger_revision: string
}

// -------------------------------------------------------------- outcomes

/**
 * Someone else saved (or deleted) it first. `currentVersion`: the version
 * the server holds now, when the RPC says (VERSION_CONFLICT's detail).
 */
export interface Conflict {
  status: 'conflict'
  currentVersion: number | null
}

/** The expense or settlement no longer exists (or never was in this group). */
export interface Gone {
  status: 'gone'
}

export type UpdateOutcome =
  | { status: 'saved'; result: UpdatedExpense }
  | Exclude<SaveOutcome, { status: 'saved' }>
  | Conflict
  | Gone

export type DeleteOutcome<R> =
  | { status: 'deleted'; result: R }
  | Exclude<SaveOutcome, { status: 'saved' }>
  | Conflict
  | Gone

export const VERSION_CONFLICT = 'VERSION_CONFLICT'
export const NOT_FOUND = new Set(['EXPENSE_NOT_FOUND', 'SETTLEMENT_NOT_FOUND'])

/** A failed call → an outcome; save_expense's codes keep their messages. */
export function editOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
): Conflict | Gone | Exclude<SaveOutcome, { status: 'saved' }> {
  const code = error?.message ?? ''
  if (status > 0 && status < 500 && code === VERSION_CONFLICT) {
    const detail = error?.details ?? ''
    return {
      status: 'conflict',
      currentVersion: /^[1-9]\d{0,8}$/.test(detail) ? Number(detail) : null,
    }
  }
  if (status > 0 && status < 500 && NOT_FOUND.has(code))
    return { status: 'gone' }
  const outcome = outcomeOfError(error, status)
  // save_expense's catch-all talks about saving; these are edits and deletes.
  if (
    outcome.status === 'rejected' &&
    outcome.message === UNRECOGNISED_REFUSAL
  ) {
    return {
      ...outcome,
      message: "That change couldn't be made. Reload and try again.",
    }
  }
  return outcome as Exclude<SaveOutcome, { status: 'saved' }>
}

// ------------------------------------------------------------ validators
// A result is checked in full before the client trusts it: a malformed one
// is "unknown" (retry the same request), never a throw.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const COUNT = /^[1-9]\d*$/
const MINOR = /^-?\d+$/
const SHARE = /^\d+$/

const matches = (re: RegExp, x: unknown) => typeof x === 'string' && re.test(x)
const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null

export const isVersion = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_147_483_647

export function isUpdatedExpense(v: unknown): v is UpdatedExpense {
  const r = record(v)
  return Boolean(
    r &&
    matches(UUID, r.expense_id) &&
    typeof r.replayed === 'boolean' &&
    matches(COUNT, r.ledger_revision) &&
    typeof r.currency === 'string' &&
    matches(COUNT, r.amount_minor) &&
    matches(COUNT, r.group_amount_minor) &&
    isVersion(r.version) &&
    Array.isArray(r.shares) &&
    r.shares.length > 0 &&
    r.shares.every((s: unknown) => {
      const x = record(s)
      return Boolean(
        x &&
        matches(UUID, x.member_id) &&
        matches(SHARE, x.share_minor) &&
        matches(MINOR, x.owed_minor),
      )
    }),
  )
}

export function isDeletedExpense(v: unknown): v is DeletedExpense {
  const r = record(v)
  return Boolean(
    r &&
    matches(UUID, r.expense_id) &&
    typeof r.replayed === 'boolean' &&
    matches(COUNT, r.ledger_revision),
  )
}

export function isDeletedSettlement(v: unknown): v is DeletedSettlement {
  const r = record(v)
  return Boolean(
    r &&
    matches(UUID, r.settlement_id) &&
    typeof r.replayed === 'boolean' &&
    matches(COUNT, r.ledger_revision),
  )
}

/** The snapshot's expenses[].version; null until the DB side ships it. */
export function snapshotVersion(row: Record<string, unknown>): number | null {
  if (!('version' in row)) return null
  if (!isVersion(row.version))
    throw new Error('Unexpected dashboard row: version')
  return row.version
}
