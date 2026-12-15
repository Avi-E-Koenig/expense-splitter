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
 * - A definite answer (saved or rejected) settles it: the unconfirmed
 *   request is cleared. A rejection wrote nothing, so the corrected draft
 *   goes out under a fresh id.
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

/** Whether the request must stay remembered as unconfirmed. */
export function staysUnconfirmed(outcome: SaveOutcome): boolean {
  return outcome.status === 'unknown'
}
