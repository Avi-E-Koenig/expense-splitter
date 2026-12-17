'use client'

import { noteLedgerChange } from '@/lib/guest/nudge'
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
import { useNumberLocale } from '@/lib/money/number-locale'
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
  overlaidView,
  overlayBalances,
  overlayCount,
  overlayDebts,
  type Mutation,
} from '@/lib/ledger/overlay'
import type { LedgerSummary } from '@/lib/dashboard/activity-page'
import type { Debt } from '@/lib/money/settle-types'
import {
  deleteExpenseStore,
  deleteSettlementStore,
  deleteSettles,
} from '@/lib/ledger/edit-requests'
import { applyFilters, type DashboardFilters } from '@/lib/dashboard/filters'
import {
  ADD_PARAM,
  ADD_VALUE,
  EDIT_PARAM,
  useEntry,
} from '../add-expense/entry-provider'
import { useEditLock } from './edit-lock'
import { focusInAnotherSheet } from '../sheet-focus'
import { FROM_PARAM, SETTLE_VALUE, TO_PARAM } from '../settle/settle-provider'

/** The activity list's heading: focus falls back to it after a delete. */
export const ACTIVITY_HEADING_ID = 'activity'

export const rowKey = (item: ActivityItem) => `${item.kind}:${item.id}`
export const editButtonId = (id: string) => `edit-expense-${id}`

type DeleteTarget =
  | { kind: 'expense'; item: ExpenseItem; invoker: string | null }
  | { kind: 'settlement'; item: SettlementItem; invoker: string | null }

interface LedgerEditApi {
  ctx: EntryContext
  /**
   * The rows the list has loaded (#166: some pages of it, not the whole
   * ledger): lookups and the overlay's originals.
   */
  snapshot: readonly ActivityItem[]
  /** The whole ledger's summary (settle-up debts, settlement times). */
  ledger: LedgerSummary
  find: (expenseId: string) => ExpenseItem | undefined
  /** The page's list: the loaded rows overlaid, then filtered, sorted. */
  view: (filters: DashboardFilters) => ActivityItem[]
  balances: Map<string, Balance> | null
  /** The whole ledger's debts and row count through the overlay. */
  debts: Debt[]
  count: number
  /** The snapshot says the edit/delete RPCs exist (capabilities). */
  ready: boolean
  /**
   * An edit or delete of this expense is in flight (no answer yet):
   * another one would start from the values it replaces and race it.
   */
  busy: (expenseId: string) => boolean
  editingId: string | null
  /**
   * The open editor claims this on mount; a save that answers late
   * checks it before closing anything (the user may have moved on to
   * another editor meanwhile).
   */
  claimEditor: () => symbol
  releaseEditor: (token: symbol) => void
  isActiveEditor: (token: symbol) => boolean
  /** The open editor's save is in flight: no sheet may replace it. */
  editorSaving: boolean
  setEditorSaving: (saving: boolean) => void
  startEdit: (expenseId: string, invoker?: HTMLElement | null) => void
  closeEdit: (focusId?: string) => void
  askDelete: (target: DeleteTarget) => void
  /** Optimistic edit: shown until it fails or the snapshot catches up. */
  /** `next` null: in flight, shown as the snapshot has it (overlay.ts). */
  applyEdit: (key: string, expenseId: string, next: ExpenseItem | null) => void
  /**
   * A write's answer: null drops it (rolled back); a revision keeps it
   * until the snapshot reaches that, with the expense's new `version`
   * when the RPC returned one (an edit). `confirmed` (an edit, #165):
   * the row as the server saved it, replacing the optimistic one; null
   * when it can't be rebuilt, so the expense stays busy (no reopening
   * from a guessed row) until the snapshot has it.
   */
  settle: (
    key: string,
    revision: string | null,
    version?: number,
    confirmed?: ExpenseItem | null,
  ) => void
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
 * server's data reaches the revision its write returned: the balances'
 * snapshot for the balances, the list's rows for the list (#166: a list
 * with more pages loaded reloads them after the page, so it can be a
 * moment behind).
 */
export function LedgerEditProvider({
  enabled,
  activity,
  ledger: pageLedger,
  pinned = null,
  balances: pageBalances,
  ledgerRevision,
  listRevision = ledgerRevision,
  children,
}: {
  /** capabilities.ledger_edit: off, no controls at all. */
  enabled: boolean
  /** The rows the list has loaded (activity-pages.tsx), newest first. */
  activity: readonly ActivityItem[]
  /** The whole ledger's summary, from the same snapshot as `balances`. */
  ledger: LedgerSummary
  /**
   * The expense a ?edit= link names, from the whole snapshot: it can be
   * on a page the list hasn't loaded.
   */
  pinned?: ExpenseItem | null
  balances: Map<string, Balance> | null
  /** The revision `balances` and `ledger` are at. */
  ledgerRevision: string
  /**
   * The revision `activity` is at: behind the page's while the list
   * re-reads its pages, never ahead (activity-pages.tsx).
   */
  listRevision?: string
  children: ReactNode
}) {
  // The add form's context: same members and categories, and the
  // browser's "today" once mounted (GroupExpenseEntry).
  const { ctx } = useEntry()
  const locale = useNumberLocale()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  // One sheet at a time (#180): every URL the page writes keeps ?edit=
  // and an open add or settle form apart, so both only come from a
  // hand-made or stale link. The form wins: two modal dialogs would each
  // trap Tab, and the editor holds no draft until it opens.
  const add = params.get(ADD_PARAM)
  const editingId =
    add === ADD_VALUE || add === SETTLE_VALUE ? null : params.get(EDIT_PARAM)

  const [mutations, setMutations] = useState<Mutation[]>([])
  const [editorSaving, setEditorSaving] = useState(false)
  const [target, setTarget] = useState<DeleteTarget | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const focusNext = useRef<string | null>(null)
  const invoker = useRef<string | null>(null)
  const editor = useRef<symbol | null>(null)
  // The URL as it is NOW: a late answer must not rebuild it from the
  // params of the render that started the request.
  const paramsRef = useRef(params)
  useEffect(() => {
    paramsRef.current = params
  }, [params])

  // One revision for everything shown (#166): while the list re-reads its
  // pages after the page moved on, the balances and summary stay the ones
  // that went with it, so a pending change is never taken out of totals
  // that don't hold its row (or put into ones that already do).
  const inStep = listRevision === ledgerRevision
  const [held, setHeld] = useState({
    balances: pageBalances,
    ledger: pageLedger,
  })
  if (
    inStep &&
    (held.balances !== pageBalances || held.ledger !== pageLedger)
  ) {
    setHeld({ balances: pageBalances, ledger: pageLedger })
  }
  const balances = inStep ? pageBalances : held.balances
  const ledger = inStep ? pageLedger : held.ledger
  const revision = /^\d+$/.test(listRevision) ? BigInt(listRevision) : null
  const live = useMemo(
    () => mutations.filter((m) => !caughtUp(m, revision)),
    [mutations, revision],
  )
  const liveBalances = live
  useEffect(() => {
    if (live.length === mutations.length) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prune what the server's data now has
    setMutations((ms) => ms.filter((m) => !caughtUp(m, revision)))
  }, [live, mutations, revision])
  // The loaded rows plus a ?edit= target from beyond them: where an
  // expense is looked up and a mutation's original is found.
  const known = useMemo(
    () =>
      pinned &&
      !activity.some((a) => a.kind === 'expense' && a.id === pinned.id)
        ? [...activity, pinned]
        : activity,
    [activity, pinned],
  )

  // Focus moves after the render that removed (or changed) the row. A
  // target that's gone or hidden (an edit took its row out of the active
  // filters; its row is collapsed) falls back to the Activity heading.
  useEffect(() => {
    const id = focusNext.current
    if (!id) return
    focusNext.current = null
    // Another sheet opened before the edit's close landed: it has focus.
    if (focusInAnotherSheet('edit')) return
    const el = document.getElementById(id)
    const target =
      el && reachable(el) ? el : document.getElementById(ACTIVITY_HEADING_ID)
    target?.focus()
  })

  const urlWithEdit = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(paramsRef.current.toString())
      if (id) {
        next.set(EDIT_PARAM, id)
        // One sheet at a time: editing closes add expense / record payment.
        next.delete(ADD_PARAM)
        next.delete(FROM_PARAM)
        next.delete(TO_PARAM)
      } else next.delete(EDIT_PARAM)
      const q = next.toString()
      return q ? `${pathname}?${q}` : pathname
    },
    [pathname],
  )

  const announce = useCallback((text: string) => {
    // Cleared first: the same text twice is still announced.
    setAnnouncement('')
    requestAnimationFrame(() => setAnnouncement(text))
  }, [])

  // The add and settle sheets live outside this provider: they read the
  // editor's pending save through the shared lock.
  const lock = useEditLock()
  useEffect(() => {
    if (!lock) return
    lock.set(editorSaving, () => announce(WAIT_FOR_EDIT))
  }, [lock, editorSaving, announce])

  const drop = (key: string) =>
    setMutations((ms) => ms.filter((m) => m.key !== key))

  const settle = useCallback(
    (
      key: string,
      rev: string | null,
      version?: number,
      confirmed?: ExpenseItem | null,
    ) => {
      if (rev === null) {
        setMutations((ms) => ms.filter((m) => m.key !== key))
        return
      }
      setMutations((ms) =>
        ms.map((m) => {
          if (m.key !== key) return m
          if (m.kind === 'edit' && confirmed !== undefined) {
            return {
              ...m,
              revision: rev,
              next:
                confirmed && version !== undefined
                  ? { ...confirmed, version }
                  : null,
            }
          }
          if (m.kind === 'edit' && m.next && version !== undefined) {
            return { ...m, revision: rev, next: { ...m.next, version } }
          }
          return { ...m, revision: rev }
        }),
      )
    },
    [],
  )

  // In flight, or saved with no row to show (an edit whose split couldn't
  // be rebuilt here): until the snapshot has it, an editor would start
  // from values that write replaced. A saved edit WITH a row doesn't
  // block: find() serves that row, so focus can return to its Edit.
  const busy = (expenseId: string) =>
    live.some(
      (m) =>
        m.kind !== 'delete-settlement' &&
        m.expenseId === expenseId &&
        (m.revision === undefined || (m.kind === 'edit' && m.next === null)),
    )

  // The expense as the server now has it: a saved (acknowledged) edit's
  // row, with the version the RPC returned, until the snapshot catches up;
  // gone once a delete of it is acknowledged. In-flight writes don't
  // count: busy() holds the editor back while they're pending.
  const find = useCallback(
    (id: string): ExpenseItem | undefined => {
      for (let i = live.length - 1; i >= 0; i--) {
        const m = live[i]!
        if (m.kind === 'delete-settlement' || m.expenseId !== id) continue
        if (m.revision === undefined) continue
        if (m.kind === 'delete-expense') return undefined
        if (m.next) return m.next
        break
      }
      return known.find(
        (a): a is ExpenseItem => a.kind === 'expense' && a.id === id,
      )
    },
    [known, live],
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
    // One write per expense at a time: never delete the expense open in
    // the editor, or one whose edit is still in flight.
    if (t.kind === 'expense' && (editingId === t.item.id || busy(t.item.id))) {
      setTarget(null)
      focusNext.current = t.invoker
      return
    }
    // An earlier unconfirmed delete of the same item is retried as it was
    // (same id, same payload): the RPC replays it if it committed.
    const store =
      t.kind === 'expense'
        ? deleteExpenseStore(t.item.id)
        : deleteSettlementStore(t.item.id)
    const pendingArgs = store.read(ctx.userId, ctx.groupId)?.args ?? null
    const args =
      pendingArgs ??
      (t.kind === 'expense'
        ? {
            p_group_id: ctx.groupId,
            p_expense_id: t.item.id,
            p_expected_version: t.item.version,
            p_request_id: newId(),
          }
        : {
            p_group_id: ctx.groupId,
            p_settlement_id: t.item.id,
            p_request_id: newId(),
          })
    const retry = pendingArgs !== null
    const key = args.p_request_id
    const label =
      t.kind === 'expense'
        ? `${t.item.description}, ${money(t.item.amount, t.item.currency, locale)}`
        : `the settlement of ${money(t.item.amount, t.item.currency, locale)}`
    focusNext.current = focusAfterRemoving(rowKey(t.item))
    setTarget(null)
    setNotice(null)
    store.write({
      userId: ctx.userId,
      args: args as never,
      sentAt: new Date().toISOString(),
    })
    setMutations((ms) => [
      ...ms.filter((m) => m.key !== key),
      t.kind === 'expense'
        ? { kind: 'delete-expense', key, expenseId: t.item.id }
        : { kind: 'delete-settlement', key, settlementId: t.item.id },
    ])
    announce(`Deleting ${label}…`)
    let outcome
    try {
      outcome =
        'p_expense_id' in args
          ? await deleteExpenseAction(ctx.userId, args)
          : await deleteSettlementAction(ctx.userId, args)
    } catch {
      outcome = { status: 'unknown' as const }
    }
    if (deleteSettles(outcome, retry)) {
      store.clear(ctx.userId, ctx.groupId, key)
    }
    if (outcome.status === 'deleted') {
      // A guest's change counts toward the save nudge (#18 part C).
      noteLedgerChange(ctx.userId, key)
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
      text = `We couldn't confirm deleting ${label}. If it's still listed, delete it again: it won't be deleted twice.`
      router.refresh()
    }
    setNotice(text)
    announce(text)
  }

  // One Map per change, so consumers (the settle form) can memo on it.
  const overlaid = useMemo(
    () => balances && overlayBalances(balances, known, liveBalances),
    [balances, known, liveBalances],
  )
  const debts = useMemo(
    () => overlayDebts(ledger.debts, known, liveBalances),
    [ledger.debts, known, liveBalances],
  )

  const api: LedgerEditApi = {
    ctx,
    snapshot: known,
    ledger,
    find,
    view: (filters) => overlaidView(activity, live, filters),
    balances: overlaid,
    debts,
    count: overlayCount(ledger.count, known, liveBalances),
    ready: enabled,
    busy,
    editingId: enabled ? editingId : null,
    claimEditor: () => {
      const token = Symbol('editor')
      editor.current = token
      return token
    },
    releaseEditor: (token) => {
      if (editor.current === token) editor.current = null
    },
    isActiveEditor: (token) => editor.current === token,
    editorSaving,
    setEditorSaving,
    startEdit: (id, from) => {
      if (editorSaving) {
        announce(WAIT_FOR_EDIT)
        return
      }
      invoker.current = from?.id ?? null
      router.push(urlWithEdit(id), { scroll: false })
    },
    closeEdit: (focusId) => {
      // An editor opened from a link has no invoker: its row's Edit (or,
      // collapsed, the Activity heading), never <body> (#180).
      focusNext.current =
        focusId ??
        invoker.current ??
        (editingId ? editButtonId(editingId) : ACTIVITY_HEADING_ID)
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
        settlementTimes={ledger.settlementTimes}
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
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </Ctx.Provider>
  )
}

/** In the document, not hidden or inert, not inside a collapsed row. */
function reachable(el: HTMLElement): boolean {
  if (!el.isConnected || el.closest('[hidden], [inert]')) return false
  // A disabled button takes no focus (Edit while its saved edit can't be
  // shown yet): the caller falls back to the Activity heading.
  if (el.matches(':disabled')) return false
  const details = el.closest('details')
  if (details && !details.open && !el.closest('summary')) return false
  return true
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * "Delete … ?" as a modal dialog: it names the item and its amount, warns
 * when settlements were recorded since, and Cancel / Esc return focus to
 * the button that opened it.
 */
function DeleteDialog({
  target,
  settlementTimes,
  onCancel,
  onConfirm,
}: {
  target: DeleteTarget | null
  settlementTimes: readonly string[]
  onCancel: () => void
  onConfirm: () => void
}) {
  const locale = useNumberLocale()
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
    target?.kind === 'expense' ? settledSince(target.item, settlementTimes) : 0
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
                  {money(target.item.amount, target.item.currency, locale)}, and
                  its split will be removed.
                </>
              ) : (
                <>
                  The payment of{' '}
                  <strong>
                    {money(target.item.amount, target.item.currency, locale)}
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

export const BUSY = 'Saving changes to this expense…'
export const EDITING = 'Close the editor to delete this expense.'
export const WAIT_FOR_EDIT = 'Wait until the open edit has saved.'

/** Edit / Delete for one expense, in its expanded row. */
export function ExpenseActions({ item }: { item: ExpenseItem }) {
  const api = useLedgerEdit()
  if (!api || !api.ready) return null
  const busy = api.busy(item.id)
  // Another expense's editor is saving: opening this one would close it.
  const block = busy
    ? BUSY
    : api.editorSaving && api.editingId !== item.id
      ? WAIT_FOR_EDIT
      : editBlock(item, api.ctx)
  const blockId = `edit-block-${item.id}`
  // The expense open in the editor can't be deleted from its row: one
  // write per expense at a time.
  const deleteBlock = busy ? BUSY : api.editingId === item.id ? EDITING : null
  const deleteBlockId = `delete-block-${item.id}`
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {/* Not editable (yet): the button stays, disabled, and says why. */}
      <button
        type="button"
        id={editButtonId(item.id)}
        aria-label={`Edit ${item.description}`}
        aria-describedby={block ? blockId : undefined}
        disabled={block !== null}
        onClick={(ev) => api.startEdit(item.id, ev.currentTarget)}
        className="min-h-11 rounded-md border border-border px-4 font-semibold disabled:cursor-not-allowed disabled:border-dashed disabled:text-text-secondary"
      >
        Edit
      </button>
      <button
        type="button"
        id={`delete-expense-${item.id}`}
        aria-label={`Delete ${item.description}`}
        aria-describedby={
          deleteBlock === null
            ? undefined
            : deleteBlock === block
              ? blockId
              : deleteBlockId
        }
        disabled={deleteBlock !== null}
        onClick={(ev) =>
          api.askDelete({ kind: 'expense', item, invoker: ev.currentTarget.id })
        }
        className="min-h-11 rounded-md px-4 font-semibold text-error disabled:cursor-not-allowed disabled:text-text-secondary"
      >
        Delete
      </button>
      {block && (
        <p id={blockId} className="w-full text-xs text-text-secondary">
          {block}
        </p>
      )}
      {deleteBlock && deleteBlock !== block && (
        <p id={deleteBlockId} className="w-full text-xs text-text-secondary">
          {deleteBlock}
        </p>
      )}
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
      // Its own surface: the settlement row's tint is too light behind red.
      className="min-h-11 rounded-md border border-border bg-surface px-3 text-sm font-semibold text-error"
    >
      Delete
    </button>
  )
}

/**
 * The list through the overlay (pending deletes gone, edits applied),
 * filtered and sorted after it: an edit can move a row or take it out of
 * the filtered results.
 */
export function useOverlaid(
  activity: readonly ActivityItem[],
  filters: DashboardFilters,
): ActivityItem[] {
  const api = useLedgerEdit()
  return api ? api.view(filters) : applyFilters(activity, filters)
}

/**
 * The whole ledger's debts and row count through the overlay (settle-up's
 * "who owes whom" and "settled up"); without the provider, as given.
 */
export function useOverlaidLedger(ledger: {
  debts: readonly Debt[]
  count: number
}): { debts: readonly Debt[]; count: number } {
  const api = useLedgerEdit()
  return api ? { debts: api.debts, count: api.count } : ledger
}

/** The balances through the overlay. */
export function useOverlaidBalances(
  balances: Map<string, Balance> | null,
): Map<string, Balance> | null {
  const api = useLedgerEdit()
  return api ? api.balances : balances
}
