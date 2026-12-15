'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  deleteExpenseAction,
  deleteSettlementAction,
} from '@/app/groups/[id]/edit-actions'
import { money } from '@/lib/dashboard/present'
import type {
  ActivityItem,
  Balance,
  ExpenseItem,
  SettlementItem,
} from '@/lib/dashboard/rows'
import type { EntryContext } from '@/lib/expenses/types'
import { editBlock, settledSince } from '@/lib/ledger/edit-draft'
import {
  caughtUp,
  overlayActivity,
  overlayBalances,
  type Mutation,
} from '@/lib/ledger/overlay'
import { EDIT_PARAM, useEntry } from '../add-expense/entry-provider'

/** The activity list's heading: focus falls back to it after a delete. */
export const ACTIVITY_HEADING_ID = 'activity'

export const rowKey = (item: ActivityItem) => `${item.kind}:${item.id}`
export const editButtonId = (id: string) => `edit-expense-${id}`

type DeleteTarget =
  | { kind: 'expense'; item: ExpenseItem; invoker: string | null }
  | { kind: 'settlement'; item: SettlementItem; invoker: string | null }

interface LedgerEditApi {
  ctx: EntryContext
  /** The server's snapshot, unfiltered (lookups, balances, warnings). */
  snapshot: readonly ActivityItem[]
  find: (expenseId: string) => ExpenseItem | undefined
  overlay: (items: readonly ActivityItem[]) => ActivityItem[]
  balances: Map<string, Balance> | null
  /** The snapshot carries versions: the edit RPCs exist (#11). */
  ready: boolean
  editingId: string | null
  startEdit: (expenseId: string, invoker?: HTMLElement | null) => void
  closeEdit: (focusId?: string) => void
  askDelete: (target: DeleteTarget) => void
  /** Optimistic edit: shown until it fails or the snapshot catches up. */
  applyEdit: (key: string, expenseId: string, next: ExpenseItem) => void
  settle: (key: string, revision: string | null) => void
  refresh: () => void
  announce: (text: string) => void
}

const Ctx = createContext<LedgerEditApi | null>(null)

/** Null outside a member's page (no edits there). */
export function useLedgerEdit(): LedgerEditApi | null {
  return useContext(Ctx)
}

const newId = () => crypto.randomUUID()

/**
 * Editing and deleting on a group page (#11). Holds the pending
 * mutations; the list and the balances read through `overlay` and
 * `balances`, so an optimistic change shows at once and a failure rolls
 * BOTH back by dropping the mutation. Each mutation leaves once the
 * server's snapshot reaches the revision its write returned.
 */
export function LedgerEditProvider({
  activity,
  balances,
  ledgerRevision,
  children,
}: {
  activity: readonly ActivityItem[]
  balances: Map<string, Balance> | null
  ledgerRevision: string
  children: ReactNode
}) {
  // The add form's context: same members and categories, and the
  // browser's "today" once mounted (GroupExpenseEntry).
  const { ctx } = useEntry()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const editingId = params.get(EDIT_PARAM)

  const [mutations, setMutations] = useState<Mutation[]>([])
  const [target, setTarget] = useState<DeleteTarget | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const focusNext = useRef<string | null>(null)
  const invoker = useRef<string | null>(null)

  const revision = /^\d+$/.test(ledgerRevision) ? BigInt(ledgerRevision) : null
  const live = useMemo(
    () => mutations.filter((m) => !caughtUp(m, revision)),
    [mutations, revision],
  )
  useEffect(() => {
    if (live.length === mutations.length) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prune what the server's data now has
    setMutations((ms) => ms.filter((m) => !caughtUp(m, revision)))
  }, [live, mutations, revision])

  // Focus moves after the render that removed the row.
  useEffect(() => {
    const id = focusNext.current
    if (!id) return
    focusNext.current = null
    document.getElementById(id)?.focus()
  })

  const urlWithEdit = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(params.toString())
      if (id) {
        next.set(EDIT_PARAM, id)
        next.delete('add')
      } else next.delete(EDIT_PARAM)
      const q = next.toString()
      return q ? `${pathname}?${q}` : pathname
    },
    [params, pathname],
  )

  const announce = useCallback((text: string) => {
    // Cleared first: the same text twice is still announced.
    setAnnouncement('')
    requestAnimationFrame(() => setAnnouncement(text))
  }, [])

  const drop = (key: string) =>
    setMutations((ms) => ms.filter((m) => m.key !== key))

  const settle = useCallback((key: string, rev: string | null) => {
    if (rev === null) {
      setMutations((ms) => ms.filter((m) => m.key !== key))
      return
    }
    setMutations((ms) =>
      ms.map((m) => (m.key === key ? { ...m, revision: rev } : m)),
    )
  }, [])

  const find = useCallback(
    (id: string) =>
      activity.find(
        (a): a is ExpenseItem => a.kind === 'expense' && a.id === id,
      ),
    [activity],
  )

  /** The row after this one, or the list heading: where focus goes. */
  function focusAfterRemoving(key: string): string {
    const row = document.querySelector(`[data-row="${CSS.escape(key)}"]`)
    let next = row?.nextElementSibling
    while (next) {
      const focusable = next.querySelector<HTMLElement>('[data-row-focus]')
      if (focusable?.id) return focusable.id
      next = next.nextElementSibling
    }
    return ACTIVITY_HEADING_ID
  }

  async function confirmDelete() {
    if (!target) return
    const t = target
    const key = newId()
    const label =
      t.kind === 'expense'
        ? `${t.item.description}, ${money(t.item.amount, t.item.currency)}`
        : `the settlement of ${money(t.item.amount, t.item.currency)}`
    focusNext.current = focusAfterRemoving(rowKey(t.item))
    setTarget(null)
    setNotice(null)
    setMutations((ms) => [
      ...ms,
      t.kind === 'expense'
        ? { kind: 'delete-expense', key, expenseId: t.item.id }
        : { kind: 'delete-settlement', key, settlementId: t.item.id },
    ])
    announce(`Deleting ${label}…`)
    let outcome
    try {
      outcome =
        t.kind === 'expense'
          ? await deleteExpenseAction(ctx.userId, {
              p_group_id: ctx.groupId,
              p_expense_id: t.item.id,
              p_expected_version: t.item.version ?? 0,
              p_request_id: key,
            })
          : await deleteSettlementAction(ctx.userId, {
              p_group_id: ctx.groupId,
              p_settlement_id: t.item.id,
              p_request_id: key,
            })
    } catch {
      outcome = { status: 'unknown' as const }
    }
    if (outcome.status === 'deleted') {
      settle(key, outcome.result.ledger_revision)
      announce(`Deleted ${label}. Balances updated.`)
      return
    }
    // Rolled back: the row and the balances come back together.
    drop(key)
    let text: string
    if (outcome.status === 'gone') {
      text = `${capital(label)} was already deleted.`
      router.refresh()
    } else if (outcome.status === 'conflict') {
      text = `${capital(label)} was changed by someone else since you opened it, so it wasn't deleted. Check it and try again.`
      router.refresh()
    } else if (outcome.status === 'rejected') {
      text = `Couldn't delete ${label}: ${outcome.message}`
    } else {
      text = `We couldn't confirm deleting ${label}. It's back in the list; try again.`
      router.refresh()
    }
    setNotice(text)
    announce(text)
  }

  const api: LedgerEditApi = {
    ctx,
    snapshot: activity,
    find,
    overlay: (items) => overlayActivity(items, live),
    balances: balances && overlayBalances(balances, activity, live),
    ready: activity.some((a) => a.kind === 'expense' && a.version !== null),
    editingId,
    startEdit: (id, from) => {
      invoker.current = from?.id ?? null
      router.push(urlWithEdit(id), { scroll: false })
    },
    closeEdit: (focusId) => {
      focusNext.current = focusId ?? invoker.current
      router.replace(urlWithEdit(null), { scroll: false })
    },
    askDelete: setTarget,
    applyEdit: (key, expenseId, next) =>
      setMutations((ms) => [...ms, { kind: 'edit', key, expenseId, next }]),
    settle,
    refresh: () => router.refresh(),
    announce,
  }

  return (
    <Ctx.Provider value={api}>
      {children}
      <DeleteDialog
        target={target}
        snapshot={activity}
        onCancel={() => {
          focusNext.current = target?.invoker ?? null
          setTarget(null)
        }}
        onConfirm={() => void confirmDelete()}
      />
      {notice && (
        <div
          role="group"
          aria-label="Change not made"
          className="fixed inset-x-4 bottom-4 z-30 flex items-start justify-between gap-3 rounded-md border border-error bg-surface p-3 text-sm shadow-lg lg:left-auto lg:w-96"
        >
          <p>{notice}</p>
          <button
            type="button"
            className="min-h-11 shrink-0 rounded-md px-3 font-semibold"
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </Ctx.Provider>
  )
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * "Delete … ?" as a modal dialog: it names the item and its amount, warns
 * when settlements were recorded since, and Cancel / Esc return focus to
 * the button that opened it.
 */
function DeleteDialog({
  target,
  snapshot,
  onCancel,
  onConfirm,
}: {
  target: DeleteTarget | null
  snapshot: readonly ActivityItem[]
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const textId = useId()
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (target && !dialog.open) dialog.showModal?.()
    if (!target && dialog.open) dialog.close()
  }, [target])

  const later =
    target?.kind === 'expense' ? settledSince(target.item, snapshot) : 0
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={textId}
      onCancel={(ev) => {
        ev.preventDefault()
        onCancel()
      }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface p-5 text-text-primary shadow-lg backdrop:bg-black/50"
    >
      {target && (
        <>
          <h2 id={titleId} className="text-lg font-bold">
            {target.kind === 'expense'
              ? 'Delete this expense?'
              : 'Delete this settlement?'}
          </h2>
          <div id={textId} className="mt-2 space-y-2 text-sm">
            <p className="[overflow-wrap:anywhere]">
              {target.kind === 'expense' ? (
                <>
                  <strong>{target.item.description}</strong>,{' '}
                  {money(target.item.amount, target.item.currency)}, and its
                  split will be removed.
                </>
              ) : (
                <>
                  The payment of{' '}
                  <strong>
                    {money(target.item.amount, target.item.currency)}
                  </strong>{' '}
                  will be removed, and balances go back to before it.
                </>
              )}{' '}
              This can&rsquo;t be undone.
            </p>
            {later > 0 && (
              <p className="rounded-md border border-warning p-2">
                {later === 1 ? 'A settlement was' : `${later} settlements were`}{' '}
                recorded after this expense. Balances will recompute, so they
                may no longer square things up.
              </p>
            )}
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={onCancel}
              className="min-h-11 rounded-md border border-border px-4 font-semibold"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="min-h-11 rounded-md bg-error px-4 font-semibold text-white dark:text-bg-primary"
            >
              {target.kind === 'expense'
                ? 'Delete expense'
                : 'Delete settlement'}
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}

/** Edit / Delete for one expense, in its expanded row. */
export function ExpenseActions({ item }: { item: ExpenseItem }) {
  const api = useLedgerEdit()
  if (!api || item.version === null) return null
  const block = editBlock(item, api.ctx)
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {block ? (
        <p className="w-full text-xs text-text-secondary">{block}</p>
      ) : (
        <button
          type="button"
          id={editButtonId(item.id)}
          aria-label={`Edit ${item.description}`}
          onClick={(ev) => api.startEdit(item.id, ev.currentTarget)}
          className="min-h-11 rounded-md border border-border px-4 font-semibold"
        >
          Edit
        </button>
      )}
      <button
        type="button"
        id={`delete-expense-${item.id}`}
        aria-label={`Delete ${item.description}`}
        onClick={(ev) =>
          api.askDelete({ kind: 'expense', item, invoker: ev.currentTarget.id })
        }
        className="min-h-11 rounded-md px-4 font-semibold text-error"
      >
        Delete
      </button>
    </div>
  )
}

/** Delete for a settlement (no edit: a wrong one is deleted and redone). */
export function SettlementActions({
  item,
  label,
}: {
  item: SettlementItem
  /** "Sam paid Taylor", for the button's name. */
  label: string
}) {
  const api = useLedgerEdit()
  if (!api || !api.ready) return null
  return (
    <button
      type="button"
      id={`delete-settlement-${item.id}`}
      data-row-focus
      aria-label={`Delete settlement: ${label}`}
      onClick={(ev) =>
        api.askDelete({
          kind: 'settlement',
          item,
          invoker: ev.currentTarget.id,
        })
      }
      className="min-h-11 rounded-md px-3 text-sm font-semibold text-error"
    >
      Delete
    </button>
  )
}

/** The list through the overlay (pending deletes gone, edits applied). */
export function useOverlaid(items: readonly ActivityItem[]): ActivityItem[] {
  const api = useLedgerEdit()
  return api ? api.overlay(items) : [...items]
}

/** The balances through the overlay. */
export function useOverlaidBalances(
  balances: Map<string, Balance> | null,
): Map<string, Balance> | null {
  const api = useLedgerEdit()
  return api ? api.balances : balances
}
