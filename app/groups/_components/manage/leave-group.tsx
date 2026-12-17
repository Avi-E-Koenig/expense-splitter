'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'
import { leaveGroupAction } from '../../manage-actions'
import { card, secondary, useWrite, WriteStatus } from './ui'

const danger =
  'min-h-11 rounded-md bg-error px-5 font-semibold text-white disabled:opacity-60 dark:text-bg-primary'

/** The caller's balance in the group, formatted; null when unreadable. */
export type LeaveBalance =
  { tone: 'owe' | 'owed'; amount: string } | { tone: 'settled' } | null

/**
 * Leave the group (#117), for a linked member who isn't the owner. Any
 * balance is allowed: leaving only unlinks the account, and the name and
 * any debts stay in the group. The confirm says what the caller owes or is
 * owed, so the leave names the ledger revision it was shown at; a change
 * meanwhile is refused (STALE_REVISION) and the confirm closes.
 *
 * While the leave is in flight the confirm can't be dismissed (Cancel is
 * disabled, Escape is blocked), so a late answer never lands on a closed
 * or reopened confirm.
 */
export function LeaveGroup({
  userId,
  group,
  ledgerRevision,
  balance,
}: {
  userId: string
  group: { id: string; name: string }
  ledgerRevision: string
  balance: LeaveBalance
}) {
  const id = useId()
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const write = useWrite(leaveGroupAction, userId)
  // The revision the open confirm was shown against: its balance holds
  // for that revision only.
  const [confirming, setConfirming] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)

  // The group changed while the confirm was open: drop it (adjusting
  // state while rendering, React's "reset on prop change"), unless a leave
  // is in flight, whose answer decides.
  if (
    confirming !== null &&
    !write.pending &&
    (confirming !== ledgerRevision || balance === null)
  ) {
    setConfirming(null)
    setChanged(true)
  }

  // The native dialog follows: closed whenever no confirm is open, and
  // focus goes to the notice when it closed because the group changed.
  useEffect(() => {
    const d = dialog.current
    if (confirming !== null || !d?.open) return
    d.close()
    if (changed) notice.current?.focus()
  }, [confirming, changed])

  function open() {
    if (write.pending) return
    write.reset()
    setChanged(false)
    setConfirming(ledgerRevision)
    dialog.current?.showModal()
  }

  async function confirm() {
    if (confirming === null || balance === null || write.pending) return
    const outcome = await write.submit({
      p_group_id: group.id,
      p_expected_revision: confirming,
    })
    // Left (or no longer a member at all): this page is gone for them.
    // /groups sends them on to a group they can still see (groupsHome);
    // replace, so Back doesn't return to this one.
    if (
      outcome.status === 'saved' ||
      (outcome.status === 'rejected' && outcome.code === 'NOT_A_MEMBER')
    ) {
      router.replace('/groups')
    } else if (
      outcome.status === 'rejected' &&
      outcome.code === 'STALE_REVISION'
    ) {
      // Close; the refreshed page shows the new balance, and leaving
      // needs a new confirm against it.
      setConfirming(null)
      setChanged(true)
      router.refresh()
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        Leave group
      </h2>
      <p
        ref={notice}
        tabIndex={-1}
        aria-live="polite"
        aria-atomic="true"
        className="text-sm empty:sr-only"
      >
        {changed
          ? 'The group changed since you opened the confirmation. Check the latest, then leave again if it’s still what you want.'
          : ''}
      </p>
      {balance === null ? (
        <p className="text-sm text-text-secondary">
          Your balance can’t be checked right now, so you can’t leave yet.
          Reload to try again.
        </p>
      ) : (
        <>
          <p className="text-sm text-text-secondary">
            You’ll lose access to this group. Your name stays on its expenses
            and payments.
          </p>
          <button
            type="button"
            onClick={open}
            className={`${secondary} self-start border-error text-error`}
          >
            Leave group…
          </button>
        </>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={`${id}-dialog-title`}
        aria-describedby={`${id}-dialog-body`}
        onCancel={(e) => {
          if (write.pending) e.preventDefault()
        }}
        onClose={() => {
          if (!write.pending) setConfirming(null)
        }}
        className="m-auto max-w-md rounded-xl border border-border bg-surface p-6 text-text-primary backdrop:bg-black/50"
      >
        <h2
          id={`${id}-dialog-title`}
          className="text-lg font-semibold [overflow-wrap:anywhere]"
        >
          Leave “{group.name}”?
        </h2>
        <div id={`${id}-dialog-body`} className="mt-2 space-y-2">
          {balance && (
            <p>
              {balance.tone === 'settled' ? (
                'You’re settled up in this group.'
              ) : (
                <>
                  {balance.tone === 'owe' ? 'You owe ' : 'You are owed '}
                  <strong>{balance.amount}</strong> in this group. Leaving
                  doesn’t settle it: the balance stays on your name, and the
                  others still see it.
                </>
              )}
            </p>
          )}
          <p>
            Your name stays on past expenses and payments so the balances still
            add up. Only the owner can add you back.
          </p>
        </div>
        <div className="mt-4">
          <WriteStatus
            rejection={write.rejection}
            unconfirmed={write.unconfirmed}
          />
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {/* Cancel first and focused: the safe choice is the default. */}
          <button
            type="button"
            autoFocus
            disabled={write.pending}
            onClick={() => setConfirming(null)}
            className={secondary}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={write.pending || balance === null || confirming === null}
            onClick={confirm}
            className={danger}
          >
            {write.pending ? 'Leaving…' : 'Leave group'}
          </button>
        </div>
      </dialog>
    </section>
  )
}
