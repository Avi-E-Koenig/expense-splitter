/**
 * Where an unconfirmed edit or delete (#11) waits for its retry: the
 * shared unconfirmedStore, one key space per operation AND target, so a
 * request survives closing the editor or reloading, and the retry sends
 * the original payload under the original id (the RPC replays it).
 *
 * Keys: expense-splitter:<operation>:<target id>:<user>:<group>:<request>.
 */
import {
  isDeleteExpenseArgs,
  isDeleteSettlementArgs,
  isUpdateArgs,
  SPLIT_TYPE_NOT_EDITABLE,
  type DeleteExpenseArgs,
  type DeleteSettlementArgs,
  type UpdateExpenseArgs,
  type UpdateOutcome,
} from './edit-contract'
import { settles } from '@/lib/expenses/submission'
import { unconfirmedStore, type UnconfirmedStore } from './requests'

const scoped =
  <A extends { p_group_id: string }>(
    check: (v: unknown) => v is A,
    target: (a: A) => string,
    id: string,
  ) =>
  (v: unknown, groupId: string): v is A =>
    check(v) && v.p_group_id === groupId && target(v) === id

export const editStore = (
  expenseId: string,
): UnconfirmedStore<UpdateExpenseArgs> =>
  unconfirmedStore(
    `edit-expense:${expenseId}`,
    scoped(isUpdateArgs, (a) => a.p_expense_id, expenseId),
  )

export const deleteExpenseStore = (
  expenseId: string,
): UnconfirmedStore<DeleteExpenseArgs> =>
  unconfirmedStore(
    `delete-expense:${expenseId}`,
    scoped(isDeleteExpenseArgs, (a) => a.p_expense_id, expenseId),
  )

export const deleteSettlementStore = (
  settlementId: string,
): UnconfirmedStore<DeleteSettlementArgs> =>
  unconfirmedStore(
    `delete-settlement:${settlementId}`,
    scoped(isDeleteSettlementArgs, (a) => a.p_settlement_id, settlementId),
  )

/**
 * Whether a delete's answer ends its request (forget it) or leaves it
 * unconfirmed (keep it; retry the same id). A refusal of a first send
 * wrote nothing. On a retry only the RPC's own answers after its replay
 * lookup (a version conflict, not found) prove the first didn't commit;
 * a refusal before the RPC (session, shape) proves nothing.
 */
export function deleteSettles(
  outcome: { status: string },
  retry: boolean,
): boolean {
  switch (outcome.status) {
    case 'deleted':
    case 'conflict':
    case 'gone':
      return true
    case 'unknown':
      return false
    default:
      return !retry
  }
}

/**
 * The same for an edit: refusals as save_expense's (#8), plus the RPC's
 * answers after its replay lookup (conflict, gone, and
 * SPLIT_TYPE_NOT_EDITABLE: final, the stored request is dropped).
 */
export function updateSettles(outcome: UpdateOutcome, retry: boolean): boolean {
  // A rebase refusal (#173) comes after the replay lookup: never written.
  if (
    outcome.status === 'conflict' ||
    outcome.status === 'gone' ||
    outcome.status === 'rebased'
  ) {
    return true
  }
  if (
    outcome.status === 'rejected' &&
    outcome.code === SPLIT_TYPE_NOT_EDITABLE
  ) {
    return true
  }
  return settles(outcome, retry)
}
