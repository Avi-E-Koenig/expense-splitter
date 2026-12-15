/**
 * Which request to send, and what to remember afterwards: the rules that
 * make a save happen at most once.
 *
 * - A fresh draft gets a fresh request id.
 * - An unconfirmed save (sent, no definite answer) is retried with the SAME
 *   id and the SAME payload: the server then either replays the stored
 *   result (it committed) or saves it now (it didn't). Never twice.
 * - If the draft changed since that unconfirmed send, sending it under a
 *   new id could add a second expense when the first one did commit. So
 *   the form asks first (confirm-new), and only an explicit "save as new"
 *   gets a new id.
 * - A definite answer settles it and the unconfirmed request is cleared:
 *   saved, or a refusal of a first send (it wrote nothing, so the
 *   corrected draft goes out under a fresh id). A refusal of a RETRY only
 *   settles it when the server refused after its replay check (see
 *   `settles`); otherwise the first send may still have committed.
 */
import { fingerprint } from './draft'
import type { SaveExpenseArgs, SaveOutcome } from './types'

export type SendPlan =
  | { kind: 'send'; args: SaveExpenseArgs; retry: boolean }
  | { kind: 'confirm-new'; unconfirmed: SaveExpenseArgs }

/** `build(id)` turns the current draft into a request with that id. */
export function planSend(
  build: (requestId: string) => SaveExpenseArgs,
  unconfirmed: SaveExpenseArgs | null,
  newId: () => string,
): SendPlan {
  if (!unconfirmed) return { kind: 'send', args: build(newId()), retry: false }
  const again = build(unconfirmed.p_request_id)
  if (fingerprint(again) === fingerprint(unconfirmed)) {
    return { kind: 'send', args: unconfirmed, retry: true }
  }
  return { kind: 'confirm-new', unconfirmed }
}

/** After the user confirmed: the changed draft as a new request. */
export function planNew(
  build: (requestId: string) => SaveExpenseArgs,
  newId: () => string,
): SendPlan {
  return { kind: 'send', args: build(newId()), retry: false }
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
  if (outcome.status === 'saved') return true
  if (outcome.status === 'unknown') return false
  if (!retry) return true
  // PARTICIPANTS_INVALID is raised on both sides of the lookup: only the
  // stale one ("not an active member") comes after it.
  return (
    AFTER_REPLAY.has(outcome.code) ||
    (outcome.code === 'PARTICIPANTS_INVALID' && outcome.stale === true)
  )
}
