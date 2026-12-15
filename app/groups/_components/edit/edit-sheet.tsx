'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { updateExpenseAction } from '@/app/groups/[id]/edit-actions'
import type { ExpenseItem } from '@/lib/dashboard/rows'
import {
  firstErrorField,
  toRequest,
  validateDraft,
  type FieldErrors,
} from '@/lib/expenses/draft'
import { fingerprint } from '@/lib/expenses/draft'
import { equalPreview } from '@/lib/expenses/preview'
import { settles } from '@/lib/expenses/submission'
import {
  DETAIL_FIELDS,
  type Draft,
  type DraftField,
} from '@/lib/expenses/types'
import type { UpdateExpenseArgs } from '@/lib/ledger/edit-contract'
import {
  conflictChanges,
  draftFromExpense,
  editBlock,
  editContext,
  settledSince,
} from '@/lib/ledger/edit-draft'
import { editedExpense } from '@/lib/ledger/overlay'
import { money } from '@/lib/dashboard/present'
import { EntryApiProvider, type EntryApi } from '../add-expense/entry-provider'
import { ExpenseForm } from '../add-expense/expense-form'
import { editButtonId, useLedgerEdit } from './ledger-edit'

const newId = () => crypto.randomUUID()

/** The open edit, while the URL says ?edit=<id> and the expense exists. */
export function EditSheet() {
  const api = useLedgerEdit()
  if (!api?.editingId) return null
  const item = api.find(api.editingId)
  if (!item || editBlock(item, api.ctx)) {
    return <MissingEdit known={Boolean(item)} />
  }
  // Keyed by expense: another expense starts from its own values.
  return <EditForm key={item.id} item={item} />
}

/** An ?edit= link for an expense that's gone (or can't be edited). */
function MissingEdit({ known }: { known: boolean }) {
  const api = useLedgerEdit()!
  return (
    <section
      aria-label="Edit expense"
      className="rounded-2xl border border-border bg-surface p-4 text-sm"
    >
      <p>
        {known
          ? "This expense can't be edited here yet."
          : 'This expense no longer exists. Someone may have deleted it.'}
      </p>
      <button
        type="button"
        onClick={() => api.closeEdit()}
        className="mt-3 min-h-11 rounded-md border border-border px-4 font-semibold"
      >
        Close
      </button>
    </section>
  )
}

type ConflictState = null | { kind: 'changed' } | { kind: 'gone' }

/**
 * Editing one expense: the add form, driven by this state through
 * EntryApi. Saving is optimistic (the row and the balances change at
 * once) and rolls back on any failure.
 *
 * A version conflict keeps the user's draft, refreshes the page's data
 * and shows, field by field, what the latest version holds: "Save mine
 * anyway" overwrites exactly those values (sent against the latest
 * version); "Use theirs" loads them into the form.
 */
function EditForm({ item }: { item: ExpenseItem }) {
  const api = useLedgerEdit()!
  const titleId = useId()
  const ref = useRef<HTMLElement>(null)
  const conflictRef = useRef<HTMLDivElement>(null)
  // The version this form edits. Moves on only when the user picks a
  // side of a conflict.
  const [base, setBase] = useState(item)
  const ctx = editContext(api.ctx, base)
  const [draft, setDraft] = useState<Draft>(() =>
    draftFromExpense(item, api.ctx),
  )
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formMessage, setFormMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<UpdateExpenseArgs | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(true)
  const [focusRequest, setFocusRequest] =
    useState<EntryApi['focusRequest']>(null)
  const [conflict, setConflict] = useState<ConflictState>(null)
  const inFlight = useRef(false)

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-field="amount"]')?.focus()
  }, [])
  useEffect(() => {
    if (conflict) conflictRef.current?.focus()
  }, [conflict])

  const latest = api.find(item.id)
  const refreshed =
    latest !== undefined &&
    latest.version !== null &&
    base.version !== null &&
    latest.version > base.version

  const focusField = useCallback((field: DraftField) => {
    if (DETAIL_FIELDS.has(field)) setDetailsOpen(true)
    setFocusRequest((r) => ({ field, seq: (r?.seq ?? 0) + 1 }))
  }, [])

  const build = (requestId: string, version: number): UpdateExpenseArgs => ({
    ...toRequest(draft, ctx, requestId),
    p_expense_id: item.id,
    p_expected_version: version,
  })

  async function send(args: UpdateExpenseArgs, retry: boolean) {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setFormMessage(null)
    setConflict(null)
    setUnconfirmed(args)
    const shares = equalPreview(draft, ctx) ?? []
    const category = ctx.categories.find((c) => c.id === draft.categoryId)
    api.applyEdit(
      args.p_request_id,
      item.id,
      editedExpense(base, {
        currency: ctx.currency,
        amount: BigInt(args.p_amount_minor),
        description: args.p_description,
        payerId: args.p_payer_member_id,
        occurredOn: args.p_occurred_on,
        category: {
          name: category?.name ?? base.category.name,
          icon: iconFor(category?.name, base, api.snapshot),
        },
        notes: args.p_notes,
        shares,
      }),
    )
    api.announce('Saving changes…')
    let outcome: Awaited<ReturnType<typeof updateExpenseAction>>
    try {
      outcome = await updateExpenseAction(ctx.userId, args)
    } catch {
      outcome = { status: 'unknown' }
    }
    inFlight.current = false
    setSaving(false)
    if (outcome.status === 'saved') {
      api.settle(args.p_request_id, outcome.result.ledger_revision)
      setUnconfirmed(null)
      api.announce(
        `Saved changes to ${args.p_description}, ${money(BigInt(outcome.result.amount_minor), ctx.currency)}.`,
      )
      api.closeEdit(editButtonId(item.id))
      return
    }
    // Any failure: the row and the balances go back to the server's.
    api.settle(args.p_request_id, null)
    if (outcome.status === 'conflict' || outcome.status === 'gone') {
      setUnconfirmed(null)
      setConflict({ kind: outcome.status === 'gone' ? 'gone' : 'changed' })
      api.refresh()
      api.announce(
        outcome.status === 'gone'
          ? 'Not saved: someone deleted this expense.'
          : 'Not saved: someone else changed this expense. Review their version.',
      )
      return
    }
    if (outcome.status === 'unknown' || !settles(outcome, retry)) {
      setFormMessage(
        "We couldn't confirm the save. Try again: it sends the same change, so it won't apply twice.",
      )
      api.announce('The save could not be confirmed.')
      return
    }
    setUnconfirmed(null)
    if (outcome.field) {
      setErrors({ [outcome.field]: outcome.message })
      focusField(outcome.field)
    } else {
      setFormMessage(outcome.message)
    }
    api.announce(`Not saved. ${outcome.message}`)
  }

  function submit() {
    if (inFlight.current) return
    // Pick a side of the conflict first: the panel says what each does.
    if (conflict) {
      conflictRef.current?.focus()
      return
    }
    if (
      unconfirmed &&
      fingerprint(
        build(unconfirmed.p_request_id, unconfirmed.p_expected_version),
      ) === fingerprint(unconfirmed)
    ) {
      void send(unconfirmed, true)
      return
    }
    const found = validateDraft(draft, ctx)
    const first = firstErrorField(found)
    if (first) {
      setErrors(found)
      focusField(first)
      return
    }
    void send(build(newId(), base.version!), false)
  }

  function saveMineAnyway() {
    if (!refreshed || !latest) return
    setBase(latest)
    const found = validateDraft(draft, ctx)
    const first = firstErrorField(found)
    if (first) {
      setConflict(null)
      setErrors(found)
      focusField(first)
      return
    }
    void send(build(newId(), latest.version!), false)
  }

  function useTheirs() {
    if (!refreshed || !latest) return
    setBase(latest)
    setDraft(draftFromExpense(latest, api.ctx))
    setErrors({})
    setConflict(null)
    setFocusRequest((r) => ({ field: 'amount', seq: (r?.seq ?? 0) + 1 }))
  }

  const entry: EntryApi = {
    mode: 'edit',
    ctx,
    isOpen: true,
    open: () => {},
    close: () => api.closeEdit(),
    draft,
    setField: (field, value) => {
      if (inFlight.current) return
      setDraft((d) => ({ ...d, [field]: value }))
      setErrors((e) =>
        e[field as DraftField] ? { ...e, [field]: undefined } : e,
      )
    },
    errors,
    formMessage,
    saving,
    unconfirmed,
    confirmingNew: false,
    submit,
    confirmNew: () => {},
    cancelNew: () => {},
    discardUnconfirmed: () => {
      setUnconfirmed(null)
      setFormMessage(null)
    },
    stale: false,
    refreshGroup: api.refresh,
    detailsOpen,
    setDetailsOpen,
    focusRequest,
    preview: equalPreview(draft, ctx),
    pending: [],
    notice: null,
    dismissNotice: () => {},
    announcement: '',
  }

  const later = settledSince(base, api.snapshot)
  const changes = refreshed ? conflictChanges(latest, draft, api.ctx) : []

  return (
    <section
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation()
          api.closeEdit()
        }
      }}
      className="fixed inset-x-0 bottom-0 z-20 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-surface p-4 shadow-lg lg:sticky lg:inset-x-auto lg:top-4 lg:bottom-auto lg:z-auto lg:max-h-[calc(100dvh-2rem)] lg:rounded-2xl lg:border lg:shadow-none"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-lg font-bold">
          Edit expense
        </h2>
        <button
          type="button"
          onClick={() => api.closeEdit()}
          className="min-h-11 min-w-11 rounded-md px-3 font-semibold"
          aria-label="Close the edit expense form"
        >
          Close
        </button>
      </div>
      {later > 0 && (
        <p className="mb-4 rounded-md border border-warning p-3 text-sm">
          {later === 1 ? 'A settlement was' : `${later} settlements were`}{' '}
          recorded after this expense. Saving changes recomputes balances, so
          they may no longer square things up.
        </p>
      )}
      {conflict && (
        <div
          ref={conflictRef}
          tabIndex={-1}
          role="group"
          aria-label="Conflicting change"
          className="mb-4 space-y-3 rounded-md border border-warning p-3 text-sm"
        >
          {conflict.kind === 'gone' ? (
            <>
              <p>
                Someone deleted this expense while you were editing it. Your
                changes weren&rsquo;t saved.
              </p>
              <button
                type="button"
                onClick={() => api.closeEdit()}
                className="min-h-11 rounded-md border border-border px-4 font-semibold"
              >
                Close
              </button>
            </>
          ) : !refreshed ? (
            <p>Someone else changed this expense. Loading their version…</p>
          ) : (
            <>
              <p>
                Someone else changed this expense while you were editing. Your
                changes are still in the form.
              </p>
              {changes.length > 0 ? (
                <table className="w-full text-left">
                  <caption className="text-left font-semibold">
                    Saving yours replaces their values:
                  </caption>
                  <thead>
                    <tr className="text-xs text-text-secondary">
                      <th scope="col" className="py-1 pr-2">
                        Field
                      </th>
                      <th scope="col" className="py-1 pr-2">
                        Theirs (saved now)
                      </th>
                      <th scope="col" className="py-1">
                        Yours
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {changes.map((c) => (
                      <tr key={c.label} className="align-top">
                        <th scope="row" className="py-1 pr-2 font-normal">
                          {c.label}
                        </th>
                        <td className="py-1 pr-2 [overflow-wrap:anywhere]">
                          {c.latest}
                        </td>
                        <td className="py-1 [overflow-wrap:anywhere]">
                          {c.mine}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>Their version already matches yours.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={saveMineAnyway}
                  className="min-h-11 rounded-md border border-border px-4 font-semibold"
                >
                  Save mine anyway
                </button>
                <button
                  type="button"
                  onClick={useTheirs}
                  className="min-h-11 rounded-md px-4 font-semibold"
                >
                  Use theirs
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <EntryApiProvider value={entry}>
        <ExpenseForm />
      </EntryApiProvider>
    </section>
  )
}

/** A category's icon, from any row that uses it (the list has no icons). */
function iconFor(
  name: string | undefined,
  base: ExpenseItem,
  snapshot: readonly {
    kind: string
    category?: { name: string; icon: string }
  }[],
): string {
  if (!name || name === base.category.name) return base.category.icon
  for (const a of snapshot) {
    if (a.category?.name === name) return a.category.icon
  }
  return 'ellipsis'
}
