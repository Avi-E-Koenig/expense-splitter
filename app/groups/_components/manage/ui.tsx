'use client'

import { useRef, useState } from 'react'
import {
  settlesRequest,
  type ManageOutcome,
  type Rejection,
} from '@/lib/groups/manage'
import type { ManageResult } from '../../manage-actions'

export const input =
  'min-h-11 w-full rounded-md border border-border bg-surface px-3 text-text-primary aria-invalid:border-error disabled:opacity-60'
export const primary =
  'min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover disabled:opacity-60 dark:text-bg-primary'
export const secondary =
  'min-h-11 rounded-md border border-border px-4 font-semibold hover:bg-bg-secondary disabled:opacity-60'
export const card = 'space-y-4 rounded-xl border border-border bg-surface p-4'

export function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? (
    <p id={id} className="text-sm text-error">
      {text}
    </p>
  ) : null
}

/** The props that tie a control to its error, when it has one. */
export function invalid(id: string, error: string | undefined) {
  return error
    ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` }
    : {}
}

export const UNCONFIRMED =
  "We couldn't confirm that change. Check your connection and try again: trying again won't apply it twice."

type Action<A> = (
  userId: string,
  args: A,
) => Promise<ManageOutcome<ManageResult>>

/**
 * One write's state. Each attempt gets a new request id, except while an
 * earlier one is unconfirmed: then every retry reuses that id, whatever
 * the arguments, until a save or a refusal from the RPC settles it
 * (settlesRequest). The RPC replays a committed request from its receipt,
 * and refuses changed arguments under the same id (IDEMPOTENCY_CONFLICT)
 * rather than applying them twice.
 */
export function useWrite<A extends { p_request_id: string }>(
  action: Action<A>,
  userId: string,
) {
  const [pending, setPending] = useState(false)
  const [rejection, setRejection] = useState<Rejection | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  // The id of an attempt whose outcome is still unknown.
  const open = useRef<string | null>(null)

  /** The outcome, also kept in state for the messages. */
  async function submit(
    args: Omit<A, 'p_request_id'>,
  ): Promise<ManageOutcome<ManageResult>> {
    const id = open.current ?? crypto.randomUUID()
    // Unconfirmed until an answer settles it (a throw leaves it so).
    open.current = id
    setPending(true)
    setRejection(null)
    setUnconfirmed(false)
    try {
      const outcome = await action(userId, {
        ...args,
        p_request_id: id,
      } as A)
      if (settlesRequest(outcome)) open.current = null
      if (outcome.status === 'unknown') setUnconfirmed(true)
      if (outcome.status === 'rejected') setRejection(outcome)
      return outcome
    } catch {
      setUnconfirmed(true)
      return { status: 'unknown' }
    } finally {
      setPending(false)
    }
  }

  function reset() {
    setRejection(null)
    setUnconfirmed(false)
  }

  return { submit, pending, rejection, unconfirmed, reset }
}

/**
 * A write's form-level message (no field), announced. Always mounted and,
 * while empty, only visually hidden (never display:none), so it stays in
 * the accessibility tree and its first message is said.
 */
export function WriteStatus({
  rejection,
  unconfirmed,
}: {
  rejection: Rejection | null
  unconfirmed: boolean
}) {
  const text = unconfirmed
    ? UNCONFIRMED
    : rejection && !rejection.field
      ? rejection.message
      : null
  return (
    <div role="alert" className="empty:sr-only">
      {text && (
        <p className="rounded-md border border-warning p-3 text-sm">{text}</p>
      )}
    </div>
  )
}
