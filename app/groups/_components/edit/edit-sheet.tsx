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
  staleManualRate,
  toRequest,
  validateDraft,
  type FieldErrors,
} from '@/lib/expenses/draft'
import {
  composedOwedPreview,
  draftPreview,
  owedPreview,
} from '@/lib/expenses/preview'
import { rateView, type QuoteState, type RateView } from '@/lib/fx/quote'
import { formatMoney } from '@/lib/money/format'
import { formatRate } from '@/lib/fx/display'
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
import { confirmedExpense, editedExpense } from '@/lib/ledger/overlay'
import { money } from '@/lib/dashboard/present'
import { useNumberLocale } from '@/lib/money/number-locale'
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'
import { EntryApiProvider, type EntryApi } from '../add-expense/entry-provider'
import { ExpenseForm } from '../add-expense/expense-form'
import { useFxQuote } from '../fx/use-fx-quote'
import { BUSY, editButtonId, useLedgerEdit } from './ledger-edit'
import { useSheetModal } from '../sheet-modal'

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
  // The group’s currency as this draft was last reviewed against (#165).
  // A rebase landing meanwhile (even a round trip back to the same code:
  // the epoch moved) changes what every amount and rate means, and it
  // doesn't bump the expense's version: the user reviews before saving.
  // The page's snapshot, or newer: what the RPC said when it refused a
  // save reviewed against an older epoch (GROUP_CURRENCY_CHANGED, #173),
  // until the refreshed snapshot catches up.
  const snapshotNow = {
    currency: api.ctx.currency,
    epoch: api.ctx.currencyEpoch ?? 0,
  }
  const [told, setTold] = useState<Reviewed | null>(null)
  const catchingUp = told !== null && told.epoch > snapshotNow.epoch
  const groupNow = catchingUp ? told : snapshotNow
  const [reviewed, setReviewed] = useState<Reviewed>(snapshotNow)
  const rebased =
    reviewed.currency !== groupNow.currency || reviewed.epoch !== groupNow.epoch
  // An unconfirmed save of this expense (an earlier visit, a reload) comes
  // back as it was sent: saving retries it under the same id.
  useEffect(() => {
    const stored = store.read(api.ctx.userId, api.ctx.groupId)
    if (!stored) return
    const args = saveArgsOf(stored.args)
    // What it was reviewed against (#173): its epoch, and that epoch's
    // currency from the rebase list. A typed rate is bound to it, so after
    // a rebase it is refused, never reused. A request stored before the
    // epoch was sent: unknown, so reviewed again if the group ever rebased.
    const was = reviewedOf(stored.args, api.ctx)
    // Its own currency, explicit (#165): never the group's of a later day.
    const restored: Draft = {
      ...draftFromRequest(args, api.ctx),
      ...(isCurrencyCode(args.p_currency) && { currency: args.p_currency }),
      ...(args.p_manual_rate !== undefined &&
        was.currency !== '' && { manualRateTo: was.currency }),
    }
    /* eslint-disable react-hooks/set-state-in-effect -- localStorage is read after hydration */
    setReviewed(was)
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

  const rebaseRef = useRef<HTMLDivElement>(null)
  const [rebaseFocus, setRebaseFocus] = useState(0)
  useEffect(() => {
    if (rebaseFocus > 0) rebaseRef.current?.focus()
  }, [rebaseFocus])
  const modal = useSheetModal(ref, true)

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
    updateArgs(
      toRequest(draft, ctx, requestId),
      item.id,
      version,
      reviewed.epoch,
    )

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
    // In today's group currency (#165): the amount itself, or converted
    // as the form shows (a kept rate from an earlier epoch: composed).
    // Without a conversion (the market pair not read yet) nothing is
    // shown early.
    const foreign = view.kind === 'foreign'
    const amount = BigInt(args.p_amount_minor)
    const groupAmount = foreign ? view.converted : amount
    if (groupAmount === null) return null
    const composed =
      foreign && view.status === 'kept' && view.rate === null
        ? (view.stored ?? null)
        : null
    if (foreign && view.rate === null && composed === null) return null
    const owed = !foreign
      ? shares
      : composed !== null
        ? composedOwedPreview(draft, ctx, composed, groupAmount)
        : owedPreview(draft, ctx, groupAmount)
    if (!owed || owed.some((o, i) => o.memberId !== shares[i]!.memberId)) {
      return null
    }
    const kept = foreign && view.status === 'kept' ? view.kept : undefined
    const category = ctx.categories.find((c) => c.id === draft.categoryId)
    // From the values SENT (normalized: a blank went as 0, exact in minor
    // units), as the snapshot's input_value will hold them.
    const inputs: Record<string, string> = {}
    const type = args.p_split_type
    if (type !== 'equal') {
      const values = args.p_split_values ?? []
      try {
        args.p_participant_ids.forEach((id, i) => {
          // In the expense's own currency's scale (#165: JPY 500 is 500).
          inputs[id] = inputValueOfWire(
            type,
            values[i] ?? '',
            isCurrencyCode(args.p_currency) ? args.p_currency : ctx.currency,
          )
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
      fx: kept
        ? {
            rate: kept.rate,
            quote: kept.quote,
            ...(base.fxEpoch !== undefined && { epoch: base.fxEpoch }),
            keep: true,
          }
        : {
            rate: foreign ? view.rate! : '1',
            quote: ctx.currency,
            epoch: ctx.currencyEpoch ?? 0,
            keep: !foreign && base.currency === ctx.currency,
          },
      description: args.p_description,
      payerId: args.p_payer_member_id,
      occurredOn: args.p_occurred_on,
      category: {
        name: category?.name ?? base.category.name,
        icon: category?.icon ?? iconFor(category?.name, base, api.snapshot),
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
    const next = optimisticRow(args, view)
    api.applyEdit(args.p_request_id, item.id, next)
    // What the preview converted to in today's group currency (the retry
    // of a stored request has none: nothing to compare).
    const previewed = !retry && view.kind === 'foreign' ? view.converted : null
    const group = {
      currency: ctx.currency,
      epoch: ctx.currencyEpoch ?? 0,
      order: (id: string) => ctx.members.find((m) => m.id === id)?.order ?? 0,
    }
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
    // A save replaces the preview's row with the one the server answered
    // (#165): its rate, debts and amounts, not the preview's.
    api.settle(
      args.p_request_id,
      outcome.status === 'saved' ? outcome.result.ledger_revision : null,
      outcome.status === 'saved' ? outcome.result.version : undefined,
      ...(outcome.status === 'saved'
        ? [
            // Answered at another epoch than this page's (a rebase in
            // another tab, or a committed edit replayed after one): its
            // amounts are in a currency the page can't read them in.
            unseenEpoch(outcome.result)
              ? null
              : confirmedExpense(next, outcome.result, group),
          ]
        : []),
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
    if (outcome.status === 'rebased') {
      // Refused, never written: the notice says why, and the page catches
      // up before the user can continue.
      setTold({ epoch: outcome.epoch, currency: outcome.currency })
      setReviewed((r) => (r.epoch === outcome.epoch ? { ...r, epoch: -1 } : r))
      api.refresh()
      setRebaseFocus((n) => n + 1)
      api.announce(`Not saved. ${rebaseText(outcome.currency)}`)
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
  /** The answer is at another epoch than this page's snapshot, or unknown (#173). */
  function unseenEpoch(result: {
    fx_epoch?: number
    group_epoch?: number
    replayed?: boolean
  }): boolean {
    const now = ctx.currencyEpoch ?? 0
    // Any other epoch (#173): a committed edit replayed after a rebase
    // answers in the currency of its own day, not the page's.
    if (result.group_epoch !== undefined) return result.group_epoch !== now
    // A replayed receipt from before group_epoch was returned: its day is
    // unknown, so nothing is converted from it.
    if (result.replayed) return true
    return result.fx_epoch !== undefined && result.fx_epoch > now
  }

  function savedText(
    args: UpdateExpenseArgs,
    result: {
      amount_minor: string
      group_amount_minor: string
      effective_group_amount_minor?: string
      fx_quote_ccy?: string
      fx_epoch?: number
      group_epoch?: number
      replayed?: boolean
    },
    previewed: bigint | null,
  ): string {
    const own = isCurrencyCode(args.p_currency) ? args.p_currency : ctx.currency
    const original = money(BigInt(result.amount_minor), own, locale)
    // In today's group currency: the answer's effective amount (#20); an
    // older database's stored one only when it is against today's.
    const current = unseenEpoch(result)
      ? null
      : (result.effective_group_amount_minor ??
        ((result.fx_quote_ccy ?? ctx.currency) === ctx.currency
          ? result.group_amount_minor
          : null))
    if (own === ctx.currency || current === null) {
      return `Saved changes to ${args.p_description}, ${original}.`
    }
    const saved = BigInt(current)
    const converted = formatMoney(saved, ctx.currency, locale)
    const text = `Saved changes to ${args.p_description}, ${original} (≈ ${converted}).`
    return previewed === null || saved === previewed
      ? text
      : `${text} Saved at the current rate: ${converted} (the preview said ${formatMoney(previewed, ctx.currency, locale)}).`
  }

  /** The group’s currency moved under the draft: review it first. */
  function holdForReview(): boolean {
    if (!rebased && !catchingUp) return false
    setRebaseFocus((n) => n + 1)
    api.announce(`Not saved. ${rebaseText(groupNow.currency)}`)
    return true
  }

  /**
   * "Review done": the draft now reads against today's currency. A typed
   * rate for the old one is dropped (never reused against the new), and
   * the version being edited is re-read: a rebase moves its converted
   * amounts without bumping its version.
   */
  function reviewRebase() {
    // Not before the page has the new currency to show (#173).
    if (inFlight.current || catchingUp) return
    const unknown = reviewed.currency === ''
    setReviewed(groupNow)
    setDraft((d) =>
      staleManualRate(d, api.ctx) || (unknown && (d.manualRate ?? '') !== '')
        ? { ...d, manualRate: '', manualRateTo: undefined }
        : d,
    )
    setErrors((e) => (e.rate ? { ...e, rate: undefined } : e))
    if (latest && latest.version === base.version) setBase(latest)
    setFocusRequest((r) => ({ field: 'amount', seq: (r?.seq ?? 0) + 1 }))
  }

  function submit() {
    if (inFlight.current) return
    if (holdForReview()) return
    // Pick a side of the conflict first: the panel says what each does.
    if (conflict) {
      conflictRef.current?.focus()
      return
    }
    // Untouched since the unconfirmed send: the same request again, always
    // against the epoch reviewed now (#173), a request stored before the
    // epoch was sent included, so the server's guard covers every retry.
    // The epoch isn't in the request hash: a committed send still replays.
    if (sent && draft === sent.draft) {
      void send({ ...sent.args, p_expected_epoch: reviewed.epoch }, true)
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
    if (holdForReview()) return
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
      // nothing, and the saved one is kept only for its own currency. The
      // currency stays explicit (the form says "none" for the group's),
      // so a rebase can't move it; a typed rate is bound to the group
      // currency it was typed against.
      setDraft((d) => ({
        ...d,
        [field]: value,
        ...(field === 'currency' && {
          currency: (value as Draft['currency']) ?? ctx.currency,
          manualRate: '',
          manualRateTo: undefined,
        }),
        ...(field === 'manualRate' && { manualRateTo: ctx.currency }),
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

  const later = settledSince(base, api.ledger.settlementTimes)
  // What "Save mine anyway" will apply over THEIR version (#165): with no
  // typed rate in the same currency, their saved rate, which the table
  // can't show as a difference.
  const applied =
    refreshed && latest
      ? appliedRateText(
          editRateView(draft, ctx, latest, quote),
          draftCurrency(draft, ctx),
          ctx.currency,
          locale,
        )
      : null
  const changes =
    refreshed && latest ? conflictChanges(latest, draft, api.ctx, locale) : []

  return (
    <section
      ref={ref}
      data-sheet="edit"
      aria-labelledby={titleId}
      role="dialog"
      aria-modal={modal || undefined}
      tabIndex={-1}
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
      {rebased && (
        <div
          ref={rebaseRef}
          tabIndex={-1}
          role="group"
          aria-label="Currency changed"
          className="mb-4 space-y-3 rounded-md border border-warning p-3 text-sm"
        >
          <p>{rebaseText(groupNow.currency)}</p>
          <button
            type="button"
            onClick={reviewRebase}
            disabled={saving || catchingUp}
            className="min-h-11 rounded-md border border-border px-4 font-semibold"
          >
            Continue editing
          </button>
        </div>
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
              {applied && <p data-applied-rate>{applied}</p>}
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

/**
 * A category's icon when the form's categories don't carry it: from any
 * loaded row that uses it.
 */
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

/** The review notice after a rebase landed under an open editor (#165). */
function rebaseText(currency: string): string {
  return `The group’s currency changed to ${currency} while you were editing. Check the amount and the rate before saving.`
}

/**
 * The rate saving would apply, and the amount it comes to, said before a
 * conflict's "Save mine anyway" (#165). null for the group's currency.
 */
function appliedRateText(
  view: RateView,
  from: CurrencyCode,
  to: CurrencyCode,
  locale: string,
): string | null {
  if (view.kind === 'identity') return null
  const rate = (r: string, quote: CurrencyCode) => {
    try {
      return formatRate(from, quote, r, locale)
    } catch {
      return `1 ${from} = ${r} ${quote}`
    }
  }
  const about =
    view.converted !== null
      ? ` (≈ ${formatMoney(view.converted, to, locale)})`
      : ''
  if (view.status === 'kept' && view.kept) {
    const k = view.kept
    const onward =
      view.rate === null ? `, converted to ${to} after a currency change` : ''
    return `Saving yours keeps their saved rate, ${rate(k.rate, k.quote)}${onward}${about}.`
  }
  if (view.manual?.canonical) {
    return `Saving yours uses your rate, ${rate(view.manual.canonical, to)}${about}.`
  }
  if (view.rate !== null) {
    return `Saving yours uses the market rate, ${rate(view.rate, to)}${about}.`
  }
  return view.status === 'missing'
    ? 'There is no market rate for this currency: enter a rate before saving yours.'
    : 'Saving yours uses the market rate when it saves.'
}

/** A group currency and epoch a draft was reviewed against (#173). */
interface Reviewed {
  /** '' when unknown (a request stored before the epoch was sent). */
  currency: CurrencyCode | ''
  /** -1 when unknown, or refused against it. */
  epoch: number
}

/**
 * What a stored request was reviewed against: its epoch, and that epoch's
 * currency (today's, or a rebase's from the list). A request without the
 * epoch is unknown unless the group never rebased.
 */
function reviewedOf(
  args: UpdateExpenseArgs,
  ctx: Pick<EntryContext, 'currency' | 'currencyEpoch' | 'rebases'>,
): Reviewed {
  const now = ctx.currencyEpoch ?? 0
  const epoch = args.p_expected_epoch
  if (epoch === undefined) {
    return now === 0
      ? { currency: ctx.currency, epoch: 0 }
      : { currency: '', epoch: -1 }
  }
  if (epoch === now) return { currency: ctx.currency, epoch }
  const rebases = ctx.rebases ?? []
  const currency =
    rebases.find((r) => r.epoch === epoch)?.to ??
    rebases.find((r) => r.epoch === epoch + 1)?.from ??
    ''
  return { currency, epoch }
}
