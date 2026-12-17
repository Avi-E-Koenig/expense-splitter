'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'
import { deleteGroupAction } from '../../manage-actions'
import { card, secondary, UNCONFIRMED, useWrite, WriteStatus } from './ui'

const danger =
  'min-h-11 rounded-md bg-error px-5 font-semibold text-white disabled:opacity-60 dark:text-bg-primary'

/**
 * Delete the group (#16), only once everyone is settled up (the RPC
 * refuses otherwise: GROUP_NOT_SETTLED), after a confirm that says what
 * goes. The delete names the ledger revision this page showed, so a change
 * made meanwhile is refused (STALE_REVISION) rather than deleted unseen.
 *
 * While the delete is in flight the confirm can't be dismissed (Cancel is
 * disabled, Escape is blocked), so its answer, deleted or refused, is
 * never left unannounced on a closed confirm (#154).
 */
export function DeleteGroup({
  userId,
  group,
  ledgerRevision,
  settled,
  expenses,
  payments,
  afterDelete,
}: {
  userId: string
  group: { id: string; name: string }
  ledgerRevision: string
  settled: boolean
  expenses: number
  payments: number
  /** Where to go once it is gone: another group, or New group. */
  afterDelete: string
}) {
  const id = useId()
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const write = useWrite(deleteGroupAction, userId)
  // The revision the open confirm was shown against. Its counts and
  // "everyone is settled" hold for that revision only.
  const [confirming, setConfirming] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)

  // The group changed while the confirm was open (a refresh after
  // STALE_REVISION, or any other): drop it (adjusting state while
  // rendering, React's pattern for "reset on prop change"), unless a
  // delete is in flight, whose answer decides. Deleting needs a fresh
  // confirm against the new counts, and only while still settled.
  if (
    confirming !== null &&
    !write.pending &&
    (confirming !== ledgerRevision || !settled)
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
    if (confirming === null || !settled || write.pending) return
    const outcome = await write.submit({
      p_group_id: group.id,
      p_expected_revision: confirming,
    })
    if (outcome.status === 'saved') {
      setConfirming(null)
      router.replace(afterDelete)
      router.refresh()
    } else if (
      outcome.status === 'rejected' &&
      (outcome.code === 'STALE_REVISION' ||
        outcome.code === 'GROUP_NOT_SETTLED')
    ) {
      // Close now; the refreshed page shows what changed, and a delete
      // needs a new confirm against it.
      setConfirming(null)
      setChanged(true)
      router.refresh()
    } else if (!dialog.current?.open) {
      // The browser closed it mid-delete and its close event hasn't run
      // yet: reopen it, so this answer is seen and can be retried.
      dialog.current?.showModal()
    }
  }

  const count = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        Delete group
      </h2>
      <p
        ref={notice}
        tabIndex={-1}
        role="status"
        className="text-sm empty:hidden"
      >
        {changed
          ? `The group changed since you opened the confirmation.${
              // A delete in flight then went unanswered: the confirm that
              // would have said so is closed, so this says it instead.
              write.unconfirmed ? ` ${UNCONFIRMED}` : ''
            } Check the latest, then delete again if it’s still what you want.`
          : ''}
      </p>
      {settled ? (
        <>
          <p className="text-sm text-text-secondary">
            Deleting removes the group and its history for everyone in it.
          </p>
          <button
            type="button"
            onClick={open}
            className={`${secondary} self-start border-error text-error`}
          >
            Delete group…
          </button>
        </>
      ) : (
        <p className="text-sm text-text-secondary">
          A group can be deleted once everyone is settled up.
        </p>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={`${id}-dialog-title`}
        aria-describedby={`${id}-dialog-body`}
        onCancel={(e) => {
          if (write.pending) e.preventDefault()
        }}
        onClose={() => {
          // Reopened since (an answer came first): this close is stale.
          if (dialog.current?.open) return
          // The browser can close it despite the prevented cancel (Chrome
          // lets a repeated Escape through): reopen it for the answer.
          if (write.pending) dialog.current?.showModal()
          else setConfirming(null)
        }}
        className="m-auto max-w-md rounded-xl border border-border bg-surface p-6 text-text-primary backdrop:bg-black/50"
      >
        <h2 id={`${id}-dialog-title`} className="text-lg font-semibold">
          Delete “{group.name}”?
        </h2>
        <p id={`${id}-dialog-body`} className="mt-2">
          This permanently removes {count(expenses, 'expense', 'expenses')} and{' '}
          {count(payments, 'payment', 'payments')} for everyone in the group. It
          can’t be undone.
        </p>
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
            disabled={write.pending || !settled || confirming === null}
            onClick={confirm}
            className={danger}
          >
            {write.pending ? 'Deleting…' : 'Delete group'}
          </button>
        </div>
      </dialog>
    </section>
  )
}
