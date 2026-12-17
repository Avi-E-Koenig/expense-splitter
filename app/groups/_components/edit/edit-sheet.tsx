'use client'

import { noteLedgerChange } from '@/lib/guest/nudge'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { updateExpenseAction } from '@/app/groups/[id]/edit-actions'
import type { ExpenseItem } from '@/lib/dashboard/rows'
import {
  amountMinor,
  draftCurrency,
  draftFromRequest,
  firstErrorField,
  staleErrorFields,
  toRequest,
  validateDraft,
  type FieldErrors,
} from '@/lib/expenses/draft'
import { draftPreview, owedPreview } from '@/lib/expenses/preview'
import { rateView, type QuoteState, type RateView } from '@/lib/fx/quote'
import { formatMoney } from '@/lib/money/format'
import {
  inputValueOfWire,
  SplitError,
  type SplitType,
} from '@/lib/expenses/split-contract'
import { splitDefaults } from '@/lib/expenses/split-draft'
import { editStore, updateSettles } from '@/lib/ledger/edit-requests'
import {
  DETAIL_FIELDS,
  type Draft,
  type DraftField,
  type EntryContext,
} from '@/lib/expenses/types'
import {
  saveArgsOf,
  updateArgs,
  type UpdateExpenseArgs,
} from '@/lib/ledger/edit-contract'
import {
  conflictChanges,
  draftFromExpense,
  editBlock,
  editContext,
  keptRate,
  settledSince,
} from '@/lib/ledger/edit-draft'
import { editedExpense } from '@/lib/ledger/overlay'
import { money } from '@/lib/dashboard/present'
import { useNumberLocale } from '@/lib/money/number-locale'
import { isCurrencyCode } from '@/lib/money/currencies'
import { EntryApiProvider, type EntryApi } from '../add-expense/entry-provider'
import { ExpenseForm } from '../add-expense/expense-form'
import { useFxQuote } from '../fx/use-fx-quote'
import { BUSY, editButtonId, useLedgerEdit } from './ledger-edit'
import { useSheetRoom } from '../sheet-room'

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
  return <EditGate key={item.id} item={item} />
}

/**
 * An editor opened (a Back to ?edit=, a stale link) while an earlier edit
 * or delete of this expense is still pending waits for it: it would start
 * from values that save is replacing. Decided at mount and cleared for
 * good once that write ends, so an editor's own pending save never swaps
 * it out.
 */
function EditGate({ item }: { item: ExpenseItem }) {
  const api = useLedgerEdit()!
  // Waiting only until that earlier write finishes, once: the editor's own
  // later saves make busy() true again and must not swap it out.
  const [waiting, setWaiting] = useState(() => api.busy(item.id))
  const busyNow = api.busy(item.id)
  if (waiting && !busyNow) setWaiting(false)
  if (waiting && busyNow) {
    return (
      <section
        aria-label="Edit expense"
        className="rounded-2xl border border-border bg-surface p-4 text-sm"
      >
        <p>{BUSY}</p>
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
  return <EditForm item={item} />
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

interface Sent {
  args: UpdateExpenseArgs
  draft: Draft
}

/**
 * The draft's rate against `item`, the version it is saved over (#165):
 * the add form's view (market, manual, missing), plus the saved rate that
 * update_expense keeps while the expense stays in its own currency and no
 * rate is typed.
 */
function editRateView(
  draft: Draft,
  ctx: EntryContext,
  item: ExpenseItem,
  quote: QuoteState | null,
): RateView {
  return rateView({
    from: draftCurrency(draft, ctx),
    to: ctx.currency,
    minor: amountMinor(draft, ctx),
    manualText: draft.manualRate ?? '',
    quote: quote ?? { kind: 'loading' },
    kept: keptRate(item, ctx),
  })
}

type ConflictState =
  | null
  /**
   * `needs`: the version the page's snapshot must reach before the panel
   * can show "their" values: the RPC's current version, else anything
   * past the version the refused request expected.
   */
  | { kind: 'changed'; needs: number }
  | { kind: 'gone' }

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
  const locale = useNumberLocale()
  const titleId = useId()
  const ref = useRef<HTMLElement>(null)
  const conflictRef = useRef<HTMLDivElement>(null)
  // The version this form edits. Moves on only when the user picks a
  // side of a conflict.
  const [base, setBase] = useState(item)
  // The version every new request is sent against: the one this draft
  // was made from. A restored unconfirmed request brings its own, so
  // changes saved since it was sent are never silently overwritten; it
  // moves on only when the user resolves a conflict.
  const [expected, setExpected] = useState(item.version)
  const ctx = editContext(api.ctx, base)
  const [draft, setDraft] = useState<Draft>(() =>
    draftFromExpense(item, api.ctx),
  )
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formMessage, setFormMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // The request sent without a definite answer, and the draft it was
  // built from: retried unchanged (same id) while the draft is untouched.
  const [sent, setSent] = useState<Sent | null>(null)
  const store = useMemo(() => editStore(item.id), [item.id])
  const token = useRef<symbol | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(true)
  const [splitOpen, setSplitOpen] = useState(false)
  const [focusRequest, setFocusRequest] =
    useState<EntryApi['focusRequest']>(null)
  const [conflict, setConflict] = useState<ConflictState>(null)
  const inFlight = useRef(false)
  // A whole-form refusal (no field to focus) moves focus to its message,
  // once it has rendered: bumped with each such answer.
  const [messageFocus, setMessageFocus] = useState(0)
  useEffect(() => {
    if (messageFocus === 0) return
    ref.current?.querySelector<HTMLElement>('[data-form-message]')?.focus()
  }, [messageFocus])
  const say = (text: string) => {
    setFormMessage(text)
    setMessageFocus((n) => n + 1)
  }

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-field="amount"]')?.focus()
  }, [])
  // This editor is the active one until it unmounts: a save answering
  // after the user closed it (or moved to another) closes nothing.
  useEffect(() => {
    const mine = api.claimEditor()
    token.current = mine
    return () => api.releaseEditor(mine)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per editor
  }, [])
  // An unconfirmed save of this expense (an earlier visit, a reload) comes
  // back as it was sent: saving retries it under the same id.
  useEffect(() => {
    const stored = store.read(api.ctx.userId, api.ctx.groupId)
    if (!stored) return
    const restored = draftFromRequest(saveArgsOf(stored.args), api.ctx)
    /* eslint-disable react-hooks/set-state-in-effect -- localStorage is read after hydration */
    setSent({ args: stored.args, draft: restored })
    setDraft(restored)
    setExpected(stored.args.p_expected_version)
    setFormMessage(
      "An earlier save of these changes wasn't confirmed. Save again to retry it: it won't apply twice.",
    )
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per editor
  }, [store])
  useEffect(() => {
    if (conflict) conflictRef.current?.focus()
  }, [conflict])
  useSheetRoom(ref, true)

  const latest = api.find(item.id)
  const refreshed =
    conflict?.kind === 'changed' &&
    latest !== undefined &&
    latest.version >= conflict.needs

  const focusField = useCallback((field: DraftField) => {
    if (DETAIL_FIELDS.has(field)) setDetailsOpen(true)
    if (field === 'split') setSplitOpen(true)
    setFocusRequest((r) => ({ field, seq: (r?.seq ?? 0) + 1 }))
  }, [])

  // The draft's rate (#12/#165): the market pair for a foreign currency,
  // read while the editor is open, against the version being edited.
  const currency = draftCurrency(draft, ctx)
  const quote = useFxQuote(currency, ctx.currency, true)
  const rate = editRateView(draft, ctx, base, quote)

  const build = (requestId: string, version: number): UpdateExpenseArgs =>
    updateArgs(toRequest(draft, ctx, requestId), item.id, version)

  /**
   * The row as this request leaves it, or null when the draft's split
   * can't be allocated for every participant here (a restored retry whose
   * member has since left): the request still goes out unchanged, but
   * nothing optimistic is shown rather than a payer with no debts.
   */
  function optimisticRow(args: UpdateExpenseArgs, view: RateView) {
    const shares = draftPreview(draft, ctx)
    const ids = new Set(args.p_participant_ids)
    if (
      !shares ||
      shares.length !== ids.size ||
      !shares.every((s) => ids.has(s.memberId))
    ) {
      return null
    }
    // In the group currency (#165): the amount itself, or converted at the
    // rate the form shows. Without one (the market pair not read yet, a
    // saved rate against a former group currency) nothing is shown early.
    const foreign = view.kind === 'foreign'
    const amount = BigInt(args.p_amount_minor)
    const groupAmount = foreign ? view.converted : amount
    if (groupAmount === null || (foreign && view.rate === null)) return null
    const owed = foreign ? owedPreview(draft, ctx, groupAmount) : shares
    if (!owed || owed.some((o, i) => o.memberId !== shares[i]!.memberId)) {
      return null
    }
    const category = ctx.categories.find((c) => c.id === draft.categoryId)
    // From the values SENT (normalized: a blank went as 0, exact in minor
    // units), as the snapshot's input_value will hold them.
    const inputs: Record<string, string> = {}
    const type = args.p_split_type
    if (type !== 'equal') {
      const values = args.p_split_values ?? []
      try {
        args.p_participant_ids.forEach((id, i) => {
          inputs[id] = inputValueOfWire(type, values[i] ?? '', ctx.currency)
        })
      } catch (error) {
        if (error instanceof SplitError) return null
        throw error
      }
    }
    return editedExpense(base, {
      currency: draftCurrency(draft, ctx),
      amount,
      groupAmount,
      fx: foreign
        ? {
            rate: view.rate!,
            quote: ctx.currency,
            keep: view.status === 'kept',
          }
        : {
            rate: '1',
            quote: ctx.currency,
            keep: base.currency === ctx.currency,
          },
      description: args.p_description,
      payerId: args.p_payer_member_id,
      occurredOn: args.p_occurred_on,
      category: {
        name: category?.name ?? base.category.name,
        icon: iconFor(category?.name, base, api.snapshot),
      },
      notes: args.p_notes,
      splitType: type,
      inputs,
      shares: shares.map((s, i) => ({ ...s, owed: owed[i]!.minor })),
    })
  }

  /**
   * `view`: the rate the form showed for this request (#165), for the
   * optimistic row and to say when the saved conversion differs from it.
   */
  async function send(
    args: UpdateExpenseArgs,
    retry: boolean,
    view: RateView = rate,
  ) {
    if (inFlight.current) return
    // Another write to this expense (a delete from its row) is in flight:
    // this one waits for it, never races it.
    if (api.busy(item.id)) {
      say(BUSY)
      return
    }
    inFlight.current = true
    setSaving(true)
    setFormMessage(null)
    setConflict(null)
    setSent({ args, draft })
    store.write({ userId: ctx.userId, args, sentAt: new Date().toISOString() })
    api.applyEdit(args.p_request_id, item.id, optimisticRow(args, view))
    // What the preview converted to, against the group's currency now (a
    // saved rate against a former one has none, nor has the retry of a
    // stored request: nothing to compare).
    const previewed =
      !retry && view.kind === 'foreign' && view.rate !== null
        ? view.converted
        : null
    api.announce('Saving changes…')
    let outcome: Awaited<ReturnType<typeof updateExpenseAction>>
    try {
      outcome = await updateExpenseAction(ctx.userId, args)
    } catch {
      outcome = { status: 'unknown' }
    }
    inFlight.current = false
    // A guest's change counts toward the save nudge (#18 part C).
    if (outcome.status === 'saved') {
      noteLedgerChange(ctx.userId, args.p_request_id)
    }
    const settled = updateSettles(outcome, retry)
    if (settled) store.clear(ctx.userId, ctx.groupId, args.p_request_id)
    // The row and the balances: the saved change stays until the snapshot
    // has it; any failure goes back to the server's.
    api.settle(
      args.p_request_id,
      outcome.status === 'saved' ? outcome.result.ledger_revision : null,
      outcome.status === 'saved' ? outcome.result.version : undefined,
    )
    // Closed, or another editor opened meanwhile: this one is done. The
    // answer is announced; nothing is closed or focused from here.
    if (!token.current || !api.isActiveEditor(token.current)) {
      if (outcome.status === 'saved') {
        api.announce(savedText(args, outcome.result, previewed))
      } else if (outcome.status !== 'unknown') {
        api.announce(`Changes to ${args.p_description} weren't saved.`)
        api.refresh()
      }
      return
    }
    setSaving(false)
    if (settled) setSent(null)
    if (outcome.status === 'saved') {
      api.announce(savedText(args, outcome.result, previewed))
      api.closeEdit(editButtonId(item.id))
      return
    }
    if (outcome.status === 'conflict' || outcome.status === 'gone') {
      setConflict(
        outcome.status === 'gone'
          ? { kind: 'gone' }
          : {
              kind: 'changed',
              needs: outcome.currentVersion ?? args.p_expected_version + 1,
            },
      )
      api.refresh()
      api.announce(
        outcome.status === 'gone'
          ? 'Not saved: someone deleted this expense.'
          : 'Not saved: someone else changed this expense. Review their version.',
      )
      return
    }
    if (!settled) {
      say(
        "We couldn't confirm the save. Try again: it sends the same change, so it won't apply twice.",
      )
      api.announce('The save could not be confirmed.')
      return
    }
    if (outcome.status !== 'rejected') return
    if (outcome.field) {
      setErrors({ [outcome.field]: outcome.message })
      focusField(outcome.field)
    } else {
      say(outcome.message)
    }
    api.announce(`Not saved. ${outcome.message}`)
  }

  /**
   * "Saved changes to Dinner, €20.00 (≈ $25.00)." in the expense's own
   * currency, and, as when adding (docs/fx.md §7, story 73), what the
   * conversion came to when it differs from the preview.
   */
  function savedText(
    args: UpdateExpenseArgs,
    result: { amount_minor: string; group_amount_minor: string },
    previewed: bigint | null,
  ): string {
    const own = isCurrencyCode(args.p_currency) ? args.p_currency : ctx.currency
    const original = money(BigInt(result.amount_minor), own, locale)
    if (own === ctx.currency || previewed === null) {
      return `Saved changes to ${args.p_description}, ${original}.`
    }
    const saved = BigInt(result.group_amount_minor)
    const converted = formatMoney(saved, ctx.currency, locale)
    const text = `Saved changes to ${args.p_description}, ${original} (≈ ${converted}).`
    return saved === previewed
      ? text
      : `${text} Saved at the current rate: ${converted} (the preview said ${formatMoney(previewed, ctx.currency, locale)}).`
  }

  function submit() {
    if (inFlight.current) return
    // Pick a side of the conflict first: the panel says what each does.
    if (conflict) {
      conflictRef.current?.focus()
      return
    }
    // Untouched since the unconfirmed send: the same request again.
    if (sent && draft === sent.draft) {
      void send(sent.args, true)
      return
    }
    // Edited (or new): validate BEFORE building a request from it.
    const found = validateDraft(draft, ctx, rate)
    const first = firstErrorField(found)
    if (first) {
      setErrors(found)
      focusField(first)
      return
    }
    // Edited after an unconfirmed send: a new request id is safe here
    // (unlike adding, #8): it carries the same expected version, so if
    // the first one did commit, this one gets a version conflict instead
    // of applying on top of it.
    if (sent) store.clear(ctx.userId, ctx.groupId, sent.args.p_request_id)
    void send(build(newId(), expected), false)
  }

  function saveMineAnyway() {
    if (!refreshed || !latest || inFlight.current) return
    setBase(latest)
    setExpected(latest.version)
    // Saved over THEIR version: its rate is what an unchanged currency
    // keeps now (#165), not the one this draft was opened with.
    const view = editRateView(draft, ctx, latest, quote)
    const found = validateDraft(draft, ctx, view)
    const first = firstErrorField(found)
    if (first) {
      setConflict(null)
      setErrors(found)
      focusField(first)
      return
    }
    void send(build(newId(), latest.version), false, view)
  }

  function useTheirs() {
    if (!refreshed || !latest) return
    setBase(latest)
    setExpected(latest.version)
    setDraft(draftFromExpense(latest, api.ctx))
    setErrors({})
    setConflict(null)
    setFocusRequest((r) => ({ field: 'amount', seq: (r?.seq ?? 0) + 1 }))
  }

  // Shared with the other sheets: while saving, none may replace this one.
  const { setEditorSaving } = api
  useEffect(() => {
    setEditorSaving(saving)
    return () => setEditorSaving(false)
  }, [saving, setEditorSaving])

  // While a save is in flight the editor stays: its answer (a refusal to
  // fix, a conflict to resolve) lands here, not on a closed sheet.
  const dismiss = () => {
    if (inFlight.current) return
    api.closeEdit()
  }

  const entry: EntryApi = {
    mode: 'edit',
    ctx,
    isOpen: true,
    open: () => {},
    close: dismiss,
    draft,
    // As the add form's (entry-provider.tsx): a split message was about
    // the amount and participants it was checked against.
    setField: (field, value) => {
      if (inFlight.current) return
      // Another currency (#165): a rate typed for the old one means
      // nothing, and the saved one is kept only for its own currency.
      setDraft((d) => ({
        ...d,
        [field]: value,
        ...(field === 'currency' && { manualRate: '' }),
      }))
      const stale = staleErrorFields(field)
      setErrors((e) =>
        stale.some((k) => e[k])
          ? { ...e, ...Object.fromEntries(stale.map((k) => [k, undefined])) }
          : e,
      )
    },
    setSplitType: (type: SplitType) => {
      if (inFlight.current) return
      setDraft((d) => ({
        ...d,
        splitType: type,
        splitInputs: splitDefaults(type, d, ctx),
      }))
      setErrors((e) => (e.split ? { ...e, split: undefined } : e))
    },
    splitOpen,
    setSplitOpen,
    errors,
    formMessage,
    saving,
    unconfirmed: sent ? saveArgsOf(sent.args) : null,
    confirmingNew: false,
    submit,
    confirmNew: () => {},
    cancelNew: () => {},
    discardUnconfirmed: () => {
      if (sent) store.clear(ctx.userId, ctx.groupId, sent.args.p_request_id)
      setSent(null)
      setFormMessage(null)
    },
    stale: false,
    refreshGroup: api.refresh,
    detailsOpen,
    setDetailsOpen,
    focusRequest,
    preview: draftPreview(draft, ctx),
    rate,
    pending: [],
    notice: null,
    dismissNotice: () => {},
    announcement: '',
  }

  const later = settledSince(base, api.snapshot)
  const changes =
    refreshed && latest ? conflictChanges(latest, draft, api.ctx, locale) : []

  return (
    <section
      ref={ref}
      data-sheet="edit"
      aria-labelledby={titleId}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation()
          ev.preventDefault()
          dismiss()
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
          onClick={dismiss}
          disabled={saving}
          className="min-h-11 min-w-11 rounded-md px-3 font-semibold disabled:cursor-not-allowed disabled:text-text-secondary"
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
