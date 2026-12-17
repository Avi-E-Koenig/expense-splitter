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
import { isSaveArgs, isUuid } from '@/lib/expenses/args'
import {
  editSplitArgs,
  splitArgsShape,
  type EditSplitArgs,
  type SplitRow,
  type SplitType,
} from '@/lib/expenses/split-contract'
import { hasValidFx } from '@/lib/fx/write-contract'
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'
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

/**
 * update_expense: save_expense's inputs plus which expense, at which
 * version, and ALWAYS the split type (editSplitArgs): a missing one means
 * "keep equal" and is refused on any other split.
 */
export type UpdateExpenseArgs = Omit<
  SaveExpenseArgs,
  'p_split_type' | 'p_split_values'
> &
  EditSplitArgs & {
    p_expense_id: string
    p_expected_version: number
    /**
     * The group's currency epoch the edit was reviewed against (#173):
     * the RPC refuses it (GROUP_CURRENCY_CHANGED) when a rebase landed
     * since. Absent from requests stored before it existed: not checked.
     */
    p_expected_epoch?: number
  }

/**
 * The update for a save request built from the form (toRequest): its
 * split keys replaced by editSplitArgs' (the type always explicit).
 */
export function updateArgs(
  save: SaveExpenseArgs,
  expenseId: string,
  expectedVersion: number,
  expectedEpoch?: number,
): UpdateExpenseArgs {
  const { p_split_type, p_split_values, ...rest } = save
  const type: SplitType = p_split_type ?? 'equal'
  const rows: SplitRow[] = (p_split_values ?? []).map((value, order) => ({
    id: save.p_participant_ids[order]!,
    order,
    value,
  }))
  return {
    ...rest,
    ...editSplitArgs(type, rows),
    p_expense_id: expenseId,
    p_expected_version: expectedVersion,
    ...(expectedEpoch !== undefined && { p_expected_epoch: expectedEpoch }),
  }
}

/** The save request an update carries (draftFromRequest reads that shape). */
export function saveArgsOf(args: UpdateExpenseArgs): SaveExpenseArgs {
  const {
    p_expense_id,
    p_expected_version,
    p_expected_epoch,
    p_split_type,
    ...rest
  } = args
  void p_expense_id
  void p_expected_version
  void p_expected_epoch
  return p_split_type === 'equal'
    ? rest
    : ({ ...rest, p_split_type } as SaveExpenseArgs)
}

/** An update's split keys: 'equal' alone (1), or a type and values (2). */
function editSplitShape(a: Record<string, unknown>): 1 | 2 | null {
  if (a.p_split_type === 'equal') return 'p_split_values' in a ? null : 1
  return 'p_split_type' in a ? splitArgsShape(a) || null : null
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

/**
 * save_expense's result plus the expense's new version, and (#20) the
 * epoch and quote currency it was saved against, with its amount in
 * today's group currency (absent from an older database).
 */
export type UpdatedExpense = SavedExpense & {
  version: number
  fx_quote_ccy?: string
  fx_epoch?: number
  effective_group_amount_minor?: string
  /** #173: the group's currency and epoch the write was made against. */
  group_currency?: string
  group_epoch?: number
}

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

/**
 * The group's currency changed since the edit was reviewed (#173): the
 * RPC refused it after its replay lookup, so nothing was written. Its
 * epoch and currency now.
 */
export interface Rebased {
  status: 'rebased'
  epoch: number
  currency: CurrencyCode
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
  | Rebased

export type DeleteOutcome<R> =
  | { status: 'deleted'; result: R }
  | Exclude<SaveOutcome, { status: 'saved' }>
  | Conflict
  | Gone

export const VERSION_CONFLICT = 'VERSION_CONFLICT'
export const GROUP_CURRENCY_CHANGED = 'GROUP_CURRENCY_CHANGED'

/** update_expense's refusals: editOutcomeOfError's, plus a rebase (#173). */
export function updateOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
  currency?: string,
): Exclude<UpdateOutcome, { status: 'saved' }> {
  if (
    status >= 400 &&
    status < 500 &&
    error?.message === GROUP_CURRENCY_CHANGED
  ) {
    const m = /^(\d{1,2}) ([A-Z]{3})$/.exec(error.details ?? '')
    if (m && isCurrencyCode(m[2])) {
      return { status: 'rebased', epoch: Number(m[1]), currency: m[2] }
    }
  }
  return editOutcomeOfError(error, status, currency)
}
/**
 * update_expense refuses an edit that would change a split it can't
 * (400, detail = the stored type). Raised after the replay lookup, so the
 * request never committed: a final answer, never retried.
 */
export const SPLIT_TYPE_NOT_EDITABLE = 'SPLIT_TYPE_NOT_EDITABLE'
export const SPLIT_NOT_EDITABLE_MESSAGE =
  "This expense's split can't be edited yet."
export const NOT_FOUND = new Set(['EXPENSE_NOT_FOUND', 'SETTLEMENT_NOT_FOUND'])

/** A failed call → an outcome; save_expense's codes keep their messages. */
export function editOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
  /** An update's amount currency, for INVALID_AMOUNT's example. */
  currency?: string,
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
  if (status >= 400 && status < 500 && code === SPLIT_TYPE_NOT_EDITABLE) {
    return {
      status: 'rejected',
      code,
      message: SPLIT_NOT_EDITABLE_MESSAGE,
    }
  }
  const outcome = outcomeOfError(error, status, currency)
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

/** A currency epoch: 0 to the 10-rebase cap. */
const isEpoch = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10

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
    hasValidFx(r) &&
    isVersion(r.version) &&
    (r.fx_quote_ccy === undefined || isCurrencyCode(r.fx_quote_ccy)) &&
    (r.fx_epoch === undefined || isEpoch(r.fx_epoch)) &&
    (r.effective_group_amount_minor === undefined ||
      matches(COUNT, r.effective_group_amount_minor)) &&
    (r.group_currency === undefined || isCurrencyCode(r.group_currency)) &&
    (r.group_epoch === undefined || isEpoch(r.group_epoch)) &&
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

/** The snapshot's expenses[].version (#101): what an edit or delete expects. */
export function snapshotVersion(row: Record<string, unknown>): number {
  if (!isVersion(row.version))
    throw new Error('Unexpected dashboard row: version')
  return row.version
}

/**
 * The snapshot's `capabilities.ledger_edit` (agreed with L1): the edit and
 * delete RPCs exist. Absent (an older database) means false, so the
 * controls never appear before their RPCs. Not inferred from expense
 * versions: a group with no expenses still has settlements to delete.
 */
export function snapshotLedgerEdit(snapshot: Record<string, unknown>): boolean {
  const caps = snapshot.capabilities
  if (caps === undefined || caps === null) return false
  if (typeof caps !== 'object' || Array.isArray(caps)) {
    throw new Error('Unexpected snapshot: capabilities')
  }
  const v = (caps as Record<string, unknown>).ledger_edit
  if (v === undefined) return false
  if (typeof v !== 'boolean') {
    throw new Error('Unexpected snapshot: capabilities.ledger_edit')
  }
  return v
}

// ---------------------------------------------------------------------------
// Argument shapes: Server Actions check what the network sent, and the
// unconfirmed-request store checks what it reads back.

function hasKeys(v: unknown, n: number): v is Record<string, unknown> {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.keys(v).length === n
  )
}

export function isUpdateArgs(v: unknown): v is UpdateExpenseArgs {
  const epoch = v && typeof v === 'object' && 'p_expected_epoch' in v ? 1 : 0
  if (!isSaveArgs(v, 2 + epoch, editSplitShape)) return false
  const a = v as unknown as Record<string, unknown>
  return (
    isUuid(a.p_expense_id) &&
    isVersion(a.p_expected_version) &&
    (epoch === 0 || isEpoch(a.p_expected_epoch))
  )
}

export function isDeleteExpenseArgs(v: unknown): v is DeleteExpenseArgs {
  return (
    hasKeys(v, 4) &&
    isUuid(v.p_group_id) &&
    isUuid(v.p_expense_id) &&
    isUuid(v.p_request_id) &&
    isVersion(v.p_expected_version)
  )
}

export function isDeleteSettlementArgs(v: unknown): v is DeleteSettlementArgs {
  return (
    hasKeys(v, 3) &&
    isUuid(v.p_group_id) &&
    isUuid(v.p_settlement_id) &&
    isUuid(v.p_request_id)
  )
}
