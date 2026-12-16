'use client'

import { useRef, useState } from 'react'
import type { ManageOutcome, Rejection } from '@/lib/groups/manage'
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
 * One write's state. A request id is kept while the outcome is unknown and
 * the arguments are unchanged, so trying again replays the same request
 * (the RPC's receipt) instead of applying it twice; any definite outcome,
 * or different arguments, gets a new id.
 */
export function useWrite<A extends { p_request_id: string }>(
  action: Action<A>,
  userId: string,
) {
  const [pending, setPending] = useState(false)
  const [rejection, setRejection] = useState<Rejection | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const last = useRef<{ id: string; key: string } | null>(null)

  /** The outcome, also kept in state for the messages. */
  async function submit(
    args: Omit<A, 'p_request_id'>,
  ): Promise<ManageOutcome<ManageResult>> {
    const key = JSON.stringify(args)
    const id = last.current?.key === key ? last.current.id : crypto.randomUUID()
    last.current = { id, key }
    setPending(true)
    setRejection(null)
    setUnconfirmed(false)
    try {
      const outcome = await action(userId, {
        ...args,
        p_request_id: id,
      } as A)
      if (outcome.status === 'unknown') {
        setUnconfirmed(true)
        return outcome
      }
      last.current = null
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

/** A write's form-level message (no field), announced. */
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
    <div role="alert" className="empty:hidden">
      {text && (
        <p className="rounded-md border border-warning p-3 text-sm">{text}</p>
      )}
    </div>
  )
}
