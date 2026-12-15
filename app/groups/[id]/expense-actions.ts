'use server'

import { revalidatePath } from 'next/cache'
import { outcomeOfError } from '@/lib/expenses/outcome'
import type {
  SaveExpenseArgs,
  SavedExpense,
  SaveOutcome,
} from '@/lib/expenses/types'
import { createActionClient } from '@/lib/supabase/server'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Save an expense: one call to save_expense as the signed-in user.
 *
 * Authorization is the database's: the RPC reads auth.uid() from this
 * request's session cookie and checks membership itself. `expectedUserId`
 * is only a guard against a stale page: the form was rendered for one
 * user, and if the session now belongs to someone else (a sign-in in
 * another tab), the save is refused rather than written as them.
 *
 * Never throws to the client: every answer is a SaveOutcome. A thrown
 * error or a 5xx is "unknown" (it may have committed), so the form keeps
 * the request and retries it unchanged.
 */
export async function saveExpenseAction(
  expectedUserId: string,
  args: SaveExpenseArgs,
): Promise<SaveOutcome> {
  if (!isArgs(args) || typeof expectedUserId !== 'string') {
    return {
      status: 'rejected',
      code: 'BAD_REQUEST',
      message: "The expense couldn't be saved. Reload and try again.",
    }
  }
  try {
    const supabase = await createActionClient()
    const { data: claims } = await supabase.auth.getClaims()
    const userId = claims?.claims?.sub
    if (typeof userId !== 'string') {
      return outcomeOfError({ message: 'NOT_AUTHENTICATED' }, 401)
    }
    if (userId !== expectedUserId) {
      return outcomeOfError({ message: 'SESSION_CHANGED' }, 409)
    }
    const { data, error, status } = await supabase.rpc('save_expense', args)
    if (error) return outcomeOfError(error, status)
    if (!isSaved(data)) return { status: 'unknown' }
    // The group page and the shared layout (the sidebar's balances).
    revalidatePath(`/groups/${args.p_group_id}`)
    revalidatePath('/groups', 'layout')
    return { status: 'saved', result: data }
  } catch {
    return { status: 'unknown' }
  }
}

// Runtime checks: an action's arguments come from the network, whatever
// the TS types say. The RPC re-validates the values themselves.
function isArgs(v: unknown): v is SaveExpenseArgs {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  const str = (k: string) => typeof a[k] === 'string'
  return (
    str('p_group_id') &&
    UUID.test(a.p_group_id as string) &&
    str('p_request_id') &&
    UUID.test(a.p_request_id as string) &&
    str('p_amount_minor') &&
    str('p_currency') &&
    str('p_payer_member_id') &&
    Array.isArray(a.p_participant_ids) &&
    a.p_participant_ids.length <= 20 &&
    a.p_participant_ids.every((x) => typeof x === 'string') &&
    str('p_occurred_on') &&
    str('p_category_id') &&
    str('p_description') &&
    (a.p_notes === null || str('p_notes')) &&
    Object.keys(a).length === 10
  )
}

function isSaved(v: unknown): v is SavedExpense {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return (
    typeof r.expense_id === 'string' &&
    typeof r.replayed === 'boolean' &&
    typeof r.ledger_revision === 'string' &&
    typeof r.amount_minor === 'string' &&
    Array.isArray(r.shares)
  )
}
