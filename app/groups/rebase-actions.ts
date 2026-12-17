'use server'

import { revalidatePath } from 'next/cache'
import { isRetryable } from '@/lib/auth/forms'
import {
  parseRebasePlan,
  rebaseOutcomeOfError,
  type RebaseOutcome,
} from '@/lib/groups/rebase'
import { isCurrencyCode } from '@/lib/money/currencies'
import { createActionClient } from '@/lib/supabase/server'

/**
 * The owner's currency change (#20, docs/fx.md §9): preview, then confirm.
 * Each is one call as the signed-in user; ownership, the rate rules and
 * the stale-preview check are the database's. `expectedUserId` only
 * guards against a stale page signed in as someone else since.
 *
 * Never throws to the client: a thrown error or a 5xx is "unknown" (a
 * confirm may have committed), and the form retries it under the same
 * request id, which the receipt replays.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const REVISION = /^(0|[1-9][0-9]{0,18})$/

export interface PreviewRebaseArgs {
  p_group_id: string
  p_currency: string
  /** A typed rate (1 current = rate new), or null for the market rate. */
  p_manual_rate: string | null
}
export interface ConfirmRebaseArgs {
  p_group_id: string
  p_request_id: string
  p_currency: string
  p_expected_revision: string
  /** The preview's snapshot (market), or null with a manual rate. */
  p_snapshot_id: string | null
  p_manual_rate: string | null
}

const BAD: RebaseOutcome = {
  status: 'rejected',
  code: 'BAD_REQUEST',
  message: "The currency couldn't be changed. Reload and try again.",
}

function manualOk(v: unknown): boolean {
  return v === null || (typeof v === 'string' && v.length <= 24)
}

function previewArgsOk(a: unknown): a is PreviewRebaseArgs {
  if (!a || typeof a !== 'object') return false
  const r = a as Record<string, unknown>
  return (
    Object.keys(r).length === 3 &&
    typeof r.p_group_id === 'string' &&
    UUID.test(r.p_group_id) &&
    typeof r.p_currency === 'string' &&
    isCurrencyCode(r.p_currency) &&
    manualOk(r.p_manual_rate)
  )
}

function confirmArgsOk(a: unknown): a is ConfirmRebaseArgs {
  if (!a || typeof a !== 'object') return false
  const r = a as Record<string, unknown>
  return (
    Object.keys(r).length === 6 &&
    typeof r.p_group_id === 'string' &&
    UUID.test(r.p_group_id) &&
    typeof r.p_request_id === 'string' &&
    UUID.test(r.p_request_id) &&
    typeof r.p_currency === 'string' &&
    isCurrencyCode(r.p_currency) &&
    typeof r.p_expected_revision === 'string' &&
    REVISION.test(r.p_expected_revision) &&
    (r.p_snapshot_id === null ||
      (typeof r.p_snapshot_id === 'string' &&
        REVISION.test(r.p_snapshot_id))) &&
    manualOk(r.p_manual_rate)
  )
}

async function call(
  rpc: 'preview_currency_rebase' | 'rebase_group_currency',
  expectedUserId: unknown,
  args: Record<string, unknown>,
  groupId: string,
): Promise<RebaseOutcome> {
  if (typeof expectedUserId !== 'string') return BAD
  try {
    const supabase = await createActionClient()
    const { data: claims, error: claimsError } = await supabase.auth.getClaims()
    if (claimsError && isRetryable(claimsError)) return { status: 'unknown' }
    const userId = claims?.claims?.sub
    if (typeof userId !== 'string') {
      return rebaseOutcomeOfError({ message: 'NOT_AUTHENTICATED' }, 401)
    }
    if (userId !== expectedUserId) {
      return rebaseOutcomeOfError({ message: 'SESSION_CHANGED' }, 409)
    }
    const { data, error, status } = await supabase.rpc(rpc, args as never)
    if (error) {
      const outcome = rebaseOutcomeOfError(error, status)
      if (outcome.status === 'rejected' && rpc === 'preview_currency_rebase') {
        // The group as it is now (RLS: members only), so the form asks
        // for a rate from the current currency, not the page's.
        const { data: g } = await supabase
          .from('groups')
          .select('default_currency')
          .eq('id', groupId)
          .maybeSingle()
        const from = (g as { default_currency?: unknown } | null)
          ?.default_currency
        if (typeof from === 'string' && isCurrencyCode(from)) {
          return { ...outcome, from }
        }
      }
      return outcome
    }
    const plan = parseRebasePlan(data)
    if (!plan) return { status: 'unknown' }
    if (rpc === 'rebase_group_currency') {
      revalidatePath(`/groups/${groupId}`, 'layout')
      revalidatePath('/groups', 'layout')
    }
    return { status: 'ok', plan }
  } catch {
    return { status: 'unknown' }
  }
}

export async function previewRebaseAction(
  expectedUserId: string,
  args: PreviewRebaseArgs,
): Promise<RebaseOutcome> {
  if (!previewArgsOk(args)) return BAD
  return call(
    'preview_currency_rebase',
    expectedUserId,
    { ...args },
    args.p_group_id,
  )
}

export async function confirmRebaseAction(
  expectedUserId: string,
  args: ConfirmRebaseArgs,
): Promise<RebaseOutcome> {
  if (!confirmArgsOk(args)) return BAD
  if ((args.p_snapshot_id === null) === (args.p_manual_rate === null))
    return BAD
  return call(
    'rebase_group_currency',
    expectedUserId,
    { ...args },
    args.p_group_id,
  )
}
