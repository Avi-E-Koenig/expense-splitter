'use server'

import { revalidatePath } from 'next/cache'
import { outcomeOfError } from '@/lib/expenses/outcome'
import { hasValidFx, manualRateArgShape } from '@/lib/fx/write-contract'
import { settleOutcomeOfError } from '@/lib/settlements/outcome'
import type {
  RecordedSettlement,
  RecordSettlementArgs,
  SettleOutcome,
} from '@/lib/settlements/types'
import { createActionClient } from '@/lib/supabase/server'
import { acceptLanguageLocale } from '@/lib/preferences/contract'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Record a settlement: one call to record_settlement as the signed-in
 * user, the same way saveExpenseAction saves an expense.
 *
 * Authorization and the net cap are the database's: the RPC reads
 * auth.uid(), takes the group lock and checks both nets inside it.
 * `expectedUserId` only guards against a stale page signed in as someone
 * else since.
 *
 * Never throws to the client: a thrown error or a 5xx is "unknown" (it may
 * have committed), so the form keeps the request and retries it unchanged.
 */
export async function recordSettlementAction(
  expectedUserId: string,
  args: RecordSettlementArgs,
  /** The page's number-format locale (#27), for the cap in a refusal. */
  locale?: string,
): Promise<SettleOutcome> {
  if (!isArgs(args) || typeof expectedUserId !== 'string') {
    return {
      status: 'rejected',
      code: 'BAD_REQUEST',
      message: "The payment couldn't be recorded. Reload and try again.",
    }
  }
  try {
    const supabase = await createActionClient()
    const { data: claims } = await supabase.auth.getClaims()
    const userId = claims?.claims?.sub
    // The session checks say the same as the expense form's.
    if (typeof userId !== 'string') {
      return asSettle(outcomeOfError({ message: 'NOT_AUTHENTICATED' }, 401))
    }
    if (userId !== expectedUserId) {
      return asSettle(outcomeOfError({ message: 'SESSION_CHANGED' }, 409))
    }
    const { data, error, status } = await supabase.rpc(
      'record_settlement',
      args,
    )
    if (error) {
      // The cap in a refusal is shown in the page's number format (#27).
      return settleOutcomeOfError(
        error,
        status,
        args.p_currency,
        // From the network: only a locale Intl resolves, else en-US.
        acceptLanguageLocale(typeof locale === 'string' ? locale : null),
      )
    }
    if (!isRecorded(data)) return { status: 'unknown' }
    // The group page and the shared layout (the sidebar's balances).
    revalidatePath(`/groups/${args.p_group_id}`)
    revalidatePath('/groups', 'layout')
    return { status: 'saved', result: data }
  } catch {
    return { status: 'unknown' }
  }
}

/** A session refusal (no field) from the expense mapping, as a settle one. */
function asSettle(outcome: ReturnType<typeof outcomeOfError>): SettleOutcome {
  if (outcome.status !== 'rejected') return { status: 'unknown' }
  return { status: 'rejected', code: outcome.code, message: outcome.message }
}

// Runtime checks: an action's arguments come from the network, whatever
// the TS types say. The RPC re-validates the values themselves.
function isArgs(v: unknown): v is RecordSettlementArgs {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  const str = (k: string) => typeof a[k] === 'string'
  const uuid = (k: string) => str(k) && UUID.test(a[k] as string)
  return (
    uuid('p_group_id') &&
    uuid('p_request_id') &&
    uuid('p_from_member') &&
    uuid('p_to_member') &&
    str('p_amount_minor') &&
    str('p_currency') &&
    str('p_occurred_on') &&
    (a.p_note === null || str('p_note')) &&
    Object.keys(a).length === 8 + (manualRateArgShape(a) ?? NaN)
  )
}

// The result is checked in full before the client sees "saved": the form
// calls BigInt() on these strings, so a malformed one must surface as
// "unknown" (retry), never as a throw.
const COUNT = /^[1-9]\d*$/
const MINOR = /^-?\d+$/
const NAT = /^\d+$/

function isRecorded(v: unknown): v is RecordedSettlement {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  const matches = (re: RegExp, x: unknown) =>
    typeof x === 'string' && re.test(x)
  return (
    matches(UUID, r.settlement_id) &&
    typeof r.replayed === 'boolean' &&
    matches(COUNT, r.ledger_revision) &&
    typeof r.currency === 'string' &&
    matches(COUNT, r.amount_minor) &&
    matches(COUNT, r.group_amount_minor) &&
    matches(UUID, r.from_member) &&
    matches(UUID, r.to_member) &&
    matches(MINOR, r.from_net_minor) &&
    matches(MINOR, r.to_net_minor) &&
    matches(NAT, r.remaining_minor) &&
    hasValidFx(r)
  )
}
