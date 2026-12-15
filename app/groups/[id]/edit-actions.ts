'use server'

import { revalidatePath } from 'next/cache'
import { isSaveArgs, isUuid } from '@/lib/expenses/args'
import { outcomeOfError } from '@/lib/expenses/outcome'
import {
  editOutcomeOfError,
  isDeletedExpense,
  isDeletedSettlement,
  isUpdatedExpense,
  isVersion,
  RPC,
  type DeletedExpense,
  type DeletedSettlement,
  type DeleteExpenseArgs,
  type DeleteOutcome,
  type DeleteSettlementArgs,
  type UpdateExpenseArgs,
  type UpdateOutcome,
} from '@/lib/ledger/edit-contract'
import { createActionClient } from '@/lib/supabase/server'

/**
 * Edit an expense, delete one, delete a settlement (#11): one RPC call
 * each, as the signed-in user, like saveExpenseAction. The database
 * authorizes (membership, version, existence); `expectedUserId` only
 * refuses a save from a page rendered for someone else.
 *
 * Never throws to the client: a thrown error or a 5xx is "unknown" (it
 * may have committed), so the client retries the same request id.
 */

const BAD_REQUEST = {
  status: 'rejected' as const,
  code: 'BAD_REQUEST',
  message: "That change couldn't be made. Reload and try again.",
}

type Client = Awaited<ReturnType<typeof createActionClient>>

/** The session's user, or the refusal to return instead. */
async function asUser(
  expectedUserId: unknown,
): Promise<
  { supabase: Client } | { refusal: ReturnType<typeof outcomeOfError> }
> {
  const supabase = await createActionClient()
  const { data: claims } = await supabase.auth.getClaims()
  const userId = claims?.claims?.sub
  if (typeof userId !== 'string') {
    return { refusal: outcomeOfError({ message: 'NOT_AUTHENTICATED' }, 401) }
  }
  if (userId !== expectedUserId) {
    return { refusal: outcomeOfError({ message: 'SESSION_CHANGED' }, 409) }
  }
  return { supabase }
}

function refresh(groupId: string) {
  revalidatePath(`/groups/${groupId}`)
  revalidatePath('/groups', 'layout')
}

export async function updateExpenseAction(
  expectedUserId: string,
  args: UpdateExpenseArgs,
): Promise<UpdateOutcome> {
  if (
    !isSaveArgs(args, 2) ||
    !isUuid(args.p_expense_id) ||
    !isVersion(args.p_expected_version)
  ) {
    return BAD_REQUEST
  }
  try {
    const user = await asUser(expectedUserId)
    if ('refusal' in user) return user.refusal as UpdateOutcome
    const { data, error, status } = await user.supabase.rpc(
      RPC.updateExpense,
      args,
    )
    if (error) return editOutcomeOfError(error, status)
    if (!isUpdatedExpense(data) || data.expense_id !== args.p_expense_id) {
      return { status: 'unknown' }
    }
    refresh(args.p_group_id)
    return { status: 'saved', result: data }
  } catch {
    return { status: 'unknown' }
  }
}

export async function deleteExpenseAction(
  expectedUserId: string,
  args: DeleteExpenseArgs,
): Promise<DeleteOutcome<DeletedExpense>> {
  if (
    !args ||
    typeof args !== 'object' ||
    Object.keys(args).length !== 4 ||
    !isUuid(args.p_group_id) ||
    !isUuid(args.p_expense_id) ||
    !isUuid(args.p_request_id) ||
    !isVersion(args.p_expected_version)
  ) {
    return BAD_REQUEST
  }
  try {
    const user = await asUser(expectedUserId)
    if ('refusal' in user) return user.refusal as DeleteOutcome<DeletedExpense>
    const { data, error, status } = await user.supabase.rpc(
      RPC.deleteExpense,
      args,
    )
    if (error) return editOutcomeOfError(error, status)
    if (!isDeletedExpense(data) || data.expense_id !== args.p_expense_id) {
      return { status: 'unknown' }
    }
    refresh(args.p_group_id)
    return { status: 'deleted', result: data }
  } catch {
    return { status: 'unknown' }
  }
}

export async function deleteSettlementAction(
  expectedUserId: string,
  args: DeleteSettlementArgs,
): Promise<DeleteOutcome<DeletedSettlement>> {
  if (
    !args ||
    typeof args !== 'object' ||
    Object.keys(args).length !== 3 ||
    !isUuid(args.p_group_id) ||
    !isUuid(args.p_settlement_id) ||
    !isUuid(args.p_request_id)
  ) {
    return BAD_REQUEST
  }
  try {
    const user = await asUser(expectedUserId)
    if ('refusal' in user) {
      return user.refusal as DeleteOutcome<DeletedSettlement>
    }
    const { data, error, status } = await user.supabase.rpc(
      RPC.deleteSettlement,
      args,
    )
    if (error) return editOutcomeOfError(error, status)
    if (
      !isDeletedSettlement(data) ||
      data.settlement_id !== args.p_settlement_id
    ) {
      return { status: 'unknown' }
    }
    refresh(args.p_group_id)
    return { status: 'deleted', result: data }
  } catch {
    return { status: 'unknown' }
  }
}
