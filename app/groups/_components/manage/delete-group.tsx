'use client'

import { useRouter } from 'next/navigation'
import { useId, useRef } from 'react'
import { deleteGroupAction } from '../../manage-actions'
import { card, secondary, useWrite, WriteStatus } from './ui'

const danger =
  'min-h-11 rounded-md bg-error px-5 font-semibold text-white disabled:opacity-60 dark:text-bg-primary'

/**
 * Delete the group (#16), only once everyone is settled up (the RPC
 * refuses otherwise: GROUP_NOT_SETTLED), after a confirm that says what
 * goes. The delete names the ledger revision this page showed, so a change
 * made meanwhile is refused (STALE_REVISION) rather than deleted unseen.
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
  const write = useWrite(deleteGroupAction, userId)

  async function confirm() {
    const outcome = await write.submit({
      p_group_id: group.id,
      p_expected_revision: ledgerRevision,
    })
    if (outcome.status === 'saved') {
      dialog.current?.close()
      router.replace(afterDelete)
      router.refresh()
    } else if (
      outcome.status === 'rejected' &&
      outcome.code === 'STALE_REVISION'
    ) {
      // Show what changed; the message stays until the next attempt.
      router.refresh()
    }
  }

  const count = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        Delete group
      </h2>
      {settled ? (
        <>
          <p className="text-sm text-text-secondary">
            Deleting removes the group and its history for everyone in it.
          </p>
          <button
            type="button"
            onClick={() => {
              write.reset()
              dialog.current?.showModal()
            }}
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
            onClick={() => dialog.current?.close()}
            className={secondary}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={write.pending}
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
