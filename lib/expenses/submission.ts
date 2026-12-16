/**
 * The add-expense form's binding of the shared at-most-once rules
 * (lib/ledger/requests.ts) to save_expense.
 */
import {
  planNew as planNewOf,
  planSend as planSendOf,
  settles as settlesOf,
  type SendPlan as SendPlanOf,
} from '@/lib/ledger/requests'
import { fingerprint } from './draft'
import type { SaveExpenseArgs, SaveOutcome } from './types'

export type SendPlan = SendPlanOf<SaveExpenseArgs>

/** `build(id)` turns the current draft into a request with that id. */
export function planSend(
  build: (requestId: string) => SaveExpenseArgs,
  unconfirmed: SaveExpenseArgs | null,
  newId: () => string,
): SendPlan {
  return planSendOf(build, unconfirmed, newId, fingerprint)
}

/** After the user confirmed: the changed draft as a new request. */
export function planNew(
  build: (requestId: string) => SaveExpenseArgs,
  newId: () => string,
): SendPlan {
  return planNewOf(build, newId)
}

/**
 * save_expense's refusals that come after its replay lookup
 * (supabase/migrations/20261215200001_save_expense.sql, step 5). Had the
 * first send committed, a retry would have been replayed before reaching
 * them, so they prove it didn't. Everything else can come earlier (input
 * checks, NOT_A_MEMBER) or before the RPC at all (SESSION_CHANGED, a 429),
 * and says nothing about the first send.
 */
const AFTER_REPLAY = new Set([
  'FX_RATE_REQUIRED',
  // #12: the rate is resolved after the lookup (fx_write_rate, step 6),
  // and the zero rule checks its result (step 7).
  'FX_RATE_NOT_ALLOWED',
  'AMOUNT_CONVERTS_TO_ZERO',
  'PAYER_NOT_MEMBER',
  'CATEGORY_NOT_IN_GROUP',
  'EXPENSE_LIMIT',
])

/**
 * Whether this answer ends the request (forget it) or leaves it
 * unconfirmed (keep it, retry it unchanged). `retry`: the same request was
 * sent before without an answer.
 */
export function settles(outcome: SaveOutcome, retry: boolean): boolean {
  // PARTICIPANTS_INVALID is raised on both sides of the lookup: only the
  // stale one ("not an active member") comes after it.
  return settlesOf(
    outcome,
    retry,
    (refusal) =>
      AFTER_REPLAY.has(refusal.code) ||
      (refusal.code === 'PARTICIPANTS_INVALID' && refusal.stale === true),
  )
}
