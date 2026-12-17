'use client'

import { noteLedgerChange } from '@/lib/guest/nudge'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { saveExpenseAction } from '@/app/groups/[id]/expense-actions'
import { mayReplaceEditor, useEditLock } from '../edit/edit-lock'
import {
  amountMinor,
  defaultDraft,
  draftCurrency,
  draftFromRequest,
  firstErrorField,
  toRequest,
  validateDraft,
  type FieldErrors,
} from '@/lib/expenses/draft'
import { rateView, type RateView } from '@/lib/fx/quote'
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'
import { useFxQuote } from '../fx/use-fx-quote'
import { focusInAnotherSheet } from '../sheet-focus'
import { draftPreview, previewDifferences } from '@/lib/expenses/preview'
import { splitDefaults } from '@/lib/expenses/split-draft'
import type { SplitType } from '@/lib/expenses/split-contract'
import {
  clearUnconfirmed,
  readLastCategory,
  readUnconfirmed,
  writeLastCategory,
  writeUnconfirmed,
} from '@/lib/expenses/storage'
import {
  planNew,
  planSend,
  settles,
  type SendPlan,
} from '@/lib/expenses/submission'
import {
  DETAIL_FIELDS,
  type Draft,
  type DraftField,
  type EntryContext,
  type SaveExpenseArgs,
  type SaveOutcome,
} from '@/lib/expenses/types'
import { formatMoney } from '@/lib/money/format'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'

/** The URL that opens the form: ?add=expense (other params kept). */
export const ADD_PARAM = 'add'
export const ADD_VALUE = 'expense'
/** The URL that opens the edit sheet: ?edit=<expense id> (#11). */
export const EDIT_PARAM = 'edit'
/** The always-present Add button: focus falls back to it on close. */
export const ADD_BUTTON_ID = 'add-expense-button'

/** A save the list shows before the server's data includes it. */
export interface PendingRow {
  requestId: string
  args: SaveExpenseArgs
  /** saving: sent; unknown: no answer; saved: waiting for the refresh. */
  state: 'saving' | 'unknown' | 'saved'
  expenseId?: string
  /** The ledger revision the save produced (a replay: the original's). */
  revision?: string
  /** The server replayed an earlier commit of this request. */
  replayed?: boolean
}

/** What stays on the page after the sheet closes (outside it). */
export type Notice =
  | {
      kind: 'saved'
      text: string
      differences: string[]
      /** The rate moved between the preview and the save (#12). */
      rateNote?: string
    }
  | { kind: 'unknown' }
  | { kind: 'rejected'; text: string }

export interface EntryApi {
  /** add (default) or edit: the form's labels follow it. */
  mode?: 'add' | 'edit'
  ctx: EntryContext
  isOpen: boolean
  open: (invoker?: HTMLElement | null) => void
  close: () => void
  draft: Draft
  setField: <K extends keyof Draft>(field: K, value: Draft[K]) => void
  setSplitType: (type: SplitType) => void
  errors: FieldErrors
  /** A message about the whole save (not one field). */
  formMessage: string | null
  saving: boolean
  /** An earlier save is unconfirmed (no answer): retry it unchanged. */
  unconfirmed: SaveExpenseArgs | null
  /** The draft changed after an unconfirmed save: ask before a new id. */
  confirmingNew: boolean
  submit: () => void
  confirmNew: () => void
  cancelNew: () => void
  discardUnconfirmed: () => void
  /** The server said the group changed (a member or category is gone). */
  stale: boolean
  refreshGroup: () => void
  detailsOpen: boolean
  setDetailsOpen: (open: boolean) => void
  /** The field to focus next (set after a failed submit). */
  splitOpen: boolean
  setSplitOpen: (open: boolean) => void
  focusRequest: { field: DraftField; seq: number } | null
  preview: ReturnType<typeof draftPreview>
  /**
   * The rate for the draft's currency (#12). Absent where the currency
   * can't change (the edit sheet): the form shows it, not a picker.
   */
  rate?: RateView
  pending: PendingRow[]
  notice: Notice | null
  dismissNotice: () => void
  /** What the live region says (polite). */
  announcement: string
}

const EntryContextReact = createContext<EntryApi | null>(null)

/**
 * Drives the same form with another state (the edit sheet, #11): the
 * form only knows EntryApi.
 */
export function EntryApiProvider({
  value,
  children,
}: {
  value: EntryApi
  children: ReactNode
}) {
  return (
    <EntryContextReact.Provider value={value}>
      {children}
    </EntryContextReact.Provider>
  )
}

export function useEntry(): EntryApi {
  const api = useContext(EntryContextReact)
  if (!api) throw new Error('useEntry outside ExpenseEntryProvider')
  return api
}

const newId = () => crypto.randomUUID()

interface ProviderProps {
  ctx: EntryContext
  knownExpenseIds: readonly string[]
  /** The snapshot's groups.ledger_revision (decimal string). */
  ledgerRevision: string
  children: ReactNode
}

/**
 * The add-expense state for one group page, held above the sheet so a save
 * keeps going (and is announced) after the sheet closes.
 *
 * `knownExpenseIds`: the expenses the server's latest render shows. A
 * saved row leaves the pending list once its id is in there (reconciled
 * by id: no duplicate, no gap).
 *
 * Keyed by user + group: client navigation to another group (or a session
 * for someone else) starts from fresh state, never with the last page's
 * draft, pending rows or unconfirmed request.
 */
export function ExpenseEntryProvider(props: ProviderProps) {
  return (
    <EntryState key={`${props.ctx.userId}:${props.ctx.groupId}`} {...props} />
  )
}

function EntryState({
  ctx,
  knownExpenseIds,
  ledgerRevision,
  children,
}: ProviderProps) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const isOpen = params.get(ADD_PARAM) === ADD_VALUE
  const openRef = useRef(isOpen)
  useEffect(() => {
    openRef.current = isOpen
  }, [isOpen])

  const [draft, setDraft] = useState<Draft>(() => defaultDraft(ctx, null))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formMessage, setFormMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [unconfirmed, setUnconfirmedState] = useState<SaveExpenseArgs | null>(
    null,
  )
  // Read by the group fix-up in the same pass as a restore: a ref, set at
  // once, not the state (which lands a render later).
  const unconfirmedRef = useRef<SaveExpenseArgs | null>(null)
  const setUnconfirmed = useCallback((args: SaveExpenseArgs | null) => {
    unconfirmedRef.current = args
    setUnconfirmedState(args)
  }, [])
  const [confirmingNew, setConfirmingNew] = useState(false)
  const [stale, setStale] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  // The split method panel ("Split equally ▾"): opened with Details when a
  // split error needs focus.
  const [splitOpen, setSplitOpen] = useState(false)
  const [focusRequest, setFocusRequest] =
    useState<EntryApi['focusRequest']>(null)
  const [pending, setPending] = useState<PendingRow[]>([])
  const [notice, setNotice] = useState<Notice | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const invoker = useRef<string | null>(null)
  const inFlight = useRef(false)
  // Whether the user edited the draft since a save went unconfirmed. Not
  // the group's fix-ups (a removed member, a deleted category): those
  // change the draft but not what the user asked to retry.
  const edited = useRef(false)
  // Whether the draft's date is still the default (today). Only then does
  // it follow a change of "today"; a restored or picked date never moves.
  const dateDefaulted = useRef(true)
  // Whether the split (participants, method, inputs) is still the default.
  // Only then does it follow a refreshed group: a member whose account was
  // deleted since (#28) drops out of the default, as in a fresh draft.
  const splitDefaulted = useRef(true)
  // False once this page's state is gone (another group, sign-out): a save
  // that answers late still settles its own storage record (settle closes
  // over its own ctx), but must not navigate or move focus.
  const live = useRef(true)
  // The context of the latest render: a save that answers late resets
  // the next draft from this, not from the one it was sent with.
  const latestCtx = useRef(ctx)
  useEffect(() => {
    latestCtx.current = ctx
  }, [ctx])
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  // After mount (localStorage is client-only): the last category, and any
  // save a previous visit sent without an answer.
  useEffect(() => {
    const last = readLastCategory(ctx.userId, ctx.groupId, ctx.categories)
    const stored = readUnconfirmed(ctx.userId, ctx.groupId)
    /* eslint-disable react-hooks/set-state-in-effect -- one-time restore
       from storage, which the server render can't see */
    if (stored) {
      setDraft(draftFromRequest(stored.args, ctx))
      if (stored.args.p_split_type) setSplitOpen(true)
      dateDefaulted.current = false
      splitDefaulted.current = false
      setUnconfirmed(stored.args)
      edited.current = false
      setPending([
        {
          requestId: stored.args.p_request_id,
          args: stored.args,
          state: 'unknown',
        },
      ])
      setNotice({ kind: 'unknown' })
    } else if (last) {
      setDraft((d) =>
        d.amount || d.description ? d : { ...d, categoryId: last },
      )
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    // Once: the provider is keyed by user + group, so another one remounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Reconcile: a saved row is done once the server's data has caught up
  // with it: its expense is listed, or the snapshot is at or past the
  // revision the save produced (so a replay of an expense deleted since
  // doesn't wait forever). Filtered in render (no frame with both), then
  // removed for good: a later delete must not bring the row back.
  const known = useMemo(() => new Set(knownExpenseIds), [knownExpenseIds])
  const snapshotRevision = useMemo(
    () => (/^\d+$/.test(ledgerRevision) ? BigInt(ledgerRevision) : null),
    [ledgerRevision],
  )
  const isDone = useCallback(
    (p: PendingRow) =>
      p.state === 'saved' &&
      ((p.expenseId !== undefined && known.has(p.expenseId)) ||
        (p.revision !== undefined &&
          snapshotRevision !== null &&
          snapshotRevision >= BigInt(p.revision))),
    [known, snapshotRevision],
  )
  const visiblePending = useMemo(
    () => pending.filter((p) => !isDone(p)),
    [pending, isDone],
  )
  // On new server data AND on new rows: an answer can land after the data
  // that already includes it.
  useEffect(() => {
    const done = pending.filter(isDone)
    if (done.length === 0) return
    /* eslint-disable react-hooks/set-state-in-effect -- prune what the
       server's data now has */
    setPending((rows) => rows.filter((p) => !isDone(p)))
    // A replay whose expense the caught-up snapshot doesn't list: the
    // earlier save went through, and the expense was deleted since.
    const gone = done.find(
      (p) => p.replayed && p.expenseId && !known.has(p.expenseId),
    )
    if (gone) {
      const text = `Your earlier save of ${gone.args.p_description} went through, but the expense has since been removed.`
      setNotice({ kind: 'saved', text, differences: [] })
      setAnnouncement(text)
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [pending, isDone, known])

  // The group changed under the draft (after a refresh): keep what is still
  // valid, drop what isn't. Not while the draft is an untouched unconfirmed
  // request: it must show what Try again sends (a removed member is marked,
  // not dropped), until the user resolves it or edits.
  useEffect(() => {
    const active = new Set(ctx.members.filter((m) => m.active).map((m) => m.id))
    setDraft((d) => {
      if (unconfirmedRef.current && !edited.current) return d
      const participantIds = splitDefaulted.current
        ? defaultDraft(ctx, null).participantIds
        : d.participantIds.filter((id) => active.has(id))
      const payerId = active.has(d.payerId) ? d.payerId : ctx.meId
      const categoryId = ctx.categories.some((c) => c.id === d.categoryId)
        ? d.categoryId
        : defaultDraft(ctx, null).categoryId
      return participantIds.length === d.participantIds.length &&
        participantIds.every((id, i) => id === d.participantIds[i]) &&
        payerId === d.payerId &&
        categoryId === d.categoryId
        ? d
        : { ...d, participantIds, payerId, categoryId }
    })
  }, [ctx])

  // "Today" moved (the browser's date replaced the server's, or midnight
  // passed): a date still at its default follows it.
  useEffect(() => {
    if (!dateDefaulted.current) return
    setDraft((d) =>
      d.occurredOn === ctx.today ? d : { ...d, occurredOn: ctx.today },
    )
  }, [ctx.today])

  const urlWith = useCallback(
    (open: boolean) => {
      const next = new URLSearchParams(params.toString())
      if (open) {
        next.set(ADD_PARAM, ADD_VALUE)
        // One sheet at a time: adding closes an open edit (#11).
        next.delete(EDIT_PARAM)
      } else next.delete(ADD_PARAM)
      const q = next.toString()
      return q ? `${pathname}?${q}` : pathname
    },
    [params, pathname],
  )

  // The draft's rate (#12): fx_pair's market pair, read while the sheet is
  // open on a foreign currency, or the typed rate.
  const currency = draftCurrency(draft, ctx)
  const quote = useFxQuote(currency, ctx.currency, isOpen)
  const minor = amountMinor(draft, ctx)
  const rate = useMemo(
    () =>
      rateView({
        from: currency,
        to: ctx.currency,
        minor,
        manualText: draft.manualRate ?? '',
        quote: quote ?? { kind: 'loading' },
      }),
    [currency, ctx.currency, minor, draft.manualRate, quote],
  )

  const editLock = useEditLock()
  const open = useCallback(
    (from?: HTMLElement | null) => {
      // Opening closes the editor: not while its save is pending (#11).
      if (!mayReplaceEditor(editLock)) return
      invoker.current = from?.id || null
      // push: Back closes the form.
      router.push(urlWith(true), { scroll: false })
    },
    [router, urlWith, editLock],
  )

  // Where focus goes once the sheet has closed. Moved in an effect after
  // the URL says closed: by then the sheet is gone and the mobile Add
  // button is no longer inert, so it can take focus.
  const focusAfterClose = useRef<string | null>(null)
  useEffect(() => {
    if (isOpen || !focusAfterClose.current) return
    const wanted = document.getElementById(focusAfterClose.current)
    focusAfterClose.current = null
    // Another sheet opened before this close landed: it has focus.
    if (focusInAnotherSheet('add')) return
    // The invoker may not be focusable any more (the mobile Add button
    // after a resize past lg is display:none): the header's then.
    const target = canFocus(wanted)
      ? wanted
      : document.getElementById(ADD_BUTTON_ID)
    target?.focus()
  }, [isOpen])

  const close = useCallback(() => {
    focusAfterClose.current = invoker.current || ADD_BUTTON_ID
    // replace: closing never leaves an entry that Back would reopen.
    router.replace(urlWith(false), { scroll: false })
  }, [router, urlWith])

  const setField = useCallback(
    <K extends keyof Draft>(field: K, value: Draft[K]) => {
      // Frozen while saving (the controls say so too): a success resets
      // the draft and would drop the edit.
      if (inFlight.current) return
      edited.current = true
      if (field === 'occurredOn') dateDefaulted.current = false
      if (
        field === 'participantIds' ||
        field === 'splitType' ||
        field === 'splitInputs'
      )
        splitDefaulted.current = false
      setDraft((d) => ({ ...d, [field]: value }))
      // The confirmation was about the draft as it was.
      setConfirmingNew(false)
      // Another currency (#12): a rate typed for the old one means nothing.
      if (field === 'currency') {
        setDraft((d) => ({ ...d, manualRate: '' }))
      }
      const key: DraftField =
        field === 'splitType' || field === 'splitInputs'
          ? 'split'
          : field === 'manualRate'
            ? 'rate'
            : (field as DraftField)
      // The amount and the participants are what a split is checked
      // against: its message was about the old ones. The amount, the
      // currency and the rate are what a conversion is checked against.
      const stale: DraftField[] =
        field === 'amount' || field === 'participantIds'
          ? [key, 'split', 'rate']
          : field === 'currency'
            ? [key, 'amount', 'rate', 'split']
            : field === 'manualRate'
              ? [key, 'amount']
              : [key]
      setErrors((e) =>
        stale.some((k) => e[k])
          ? { ...e, ...Object.fromEntries(stale.map((k) => [k, undefined])) }
          : e,
      )
    },
    [],
  )

  /** A new split method starts from a valid split (one share each…). */
  const setSplitType = useCallback(
    (type: SplitType) => {
      if (inFlight.current) return
      edited.current = true
      splitDefaulted.current = false
      setDraft((d) => ({
        ...d,
        splitType: type,
        splitInputs: splitDefaults(type, d, ctx),
      }))
      setConfirmingNew(false)
      setErrors((e) => (e.split ? { ...e, split: undefined } : e))
    },
    [ctx],
  )

  const focusField = useCallback((field: DraftField) => {
    // A field inside the collapsed Details must be visible before focus.
    if (DETAIL_FIELDS.has(field)) setDetailsOpen(true)
    if (field === 'split') setSplitOpen(true)
    setFocusRequest((r) => ({ field, seq: (r?.seq ?? 0) + 1 }))
  }, [])

  const settle = useCallback(
    (
      args: SaveExpenseArgs,
      outcome: SaveOutcome,
      previewed: ReturnType<typeof draftPreview>,
      /** The group-currency amount the preview showed (#12), if foreign. */
      previewedConverted: bigint | null,
      retry: boolean,
    ) => {
      if (outcome.status === 'unknown' || !settles(outcome, retry)) {
        // Still unconfirmed: keep the request (and its record) for a retry.
        setPending((rows) =>
          rows.map((r) =>
            r.requestId === args.p_request_id ? { ...r, state: 'unknown' } : r,
          ),
        )
        setNotice({ kind: 'unknown' })
        if (outcome.status === 'rejected') {
          // A refused retry: the first send may still have gone through.
          setFormMessage(
            `The retry failed: ${outcome.message} Your earlier save is still unconfirmed (it may have gone through), so it's kept: try again once that's sorted, or discard it.`,
          )
          setAnnouncement(
            `The retry failed. ${outcome.message} The earlier save is still unconfirmed.`,
          )
        } else {
          setFormMessage(
            "We couldn't confirm the save. Try again: it sends the same expense, so it won't be added twice.",
          )
          setAnnouncement('The save could not be confirmed.')
        }
        return
      }
      clearUnconfirmed(ctx.userId, ctx.groupId, args.p_request_id)
      setUnconfirmed(null)
      if (outcome.status === 'rejected') {
        setPending((rows) =>
          rows.filter((r) => r.requestId !== args.p_request_id),
        )
        setStale(Boolean(outcome.stale))
        if (outcome.field) {
          setErrors({ [outcome.field]: outcome.message })
          setFormMessage(null)
          focusField(outcome.field)
        } else {
          setFormMessage(outcome.message)
        }
        setNotice({ kind: 'rejected', text: outcome.message })
        setAnnouncement(`Not saved. ${outcome.message}`)
        return
      }
      const result = outcome.result
      setPending((rows) =>
        rows.map((r) =>
          r.requestId === args.p_request_id
            ? {
                ...r,
                state: 'saved',
                expenseId: result.expense_id,
                revision: result.ledger_revision,
                replayed: result.replayed,
              }
            : r,
        ),
      )
      // Only a category the group still has (a replay can carry one that
      // was deleted since): defaultDraft below checks it too.
      if (ctx.categories.some((c) => c.id === args.p_category_id)) {
        writeLastCategory(ctx.userId, ctx.groupId, args.p_category_id)
      }
      const name = (id: string) =>
        ctx.members.find((m) => m.id === id)?.name ?? 'Someone'
      const locale = ctx.locale ?? FALLBACK_LOCALE
      // Shares are in the expense's own currency (#12).
      const currency: CurrencyCode = isCurrencyCode(args.p_currency)
        ? args.p_currency
        : ctx.currency
      const money = (minor: bigint | null) =>
        minor === null ? 'nothing' : formatMoney(minor, currency, locale)
      // No valid preview (a stored request retried after its group
      // changed): nothing to compare, not "every share differs".
      const differences = (
        previewed ? previewDifferences(previewed, result) : []
      ).map(
        (d) => `${name(d.memberId)}: ${money(d.previewed)} → ${money(d.saved)}`,
      )
      const original = formatMoney(
        BigInt(result.amount_minor),
        currency,
        locale,
      )
      const converted = formatMoney(
        BigInt(result.group_amount_minor),
        ctx.currency,
        locale,
      )
      const text =
        currency === ctx.currency
          ? `Saved ${args.p_description}, ${original}.`
          : `Saved ${args.p_description}, ${original} (≈ ${converted}).`
      // The rate can move between the preview and the save (a refresh of
      // the cache): say what was saved (docs/fx.md §7, story 73).
      const rateMoved =
        previewedConverted !== null &&
        BigInt(result.group_amount_minor) !== previewedConverted
      const rateText = rateMoved
        ? `Saved at the current rate: ${converted} (the preview said ${formatMoney(previewedConverted, ctx.currency, locale)}).`
        : null
      setNotice({
        kind: 'saved',
        text,
        differences,
        ...(rateText && { rateNote: rateText }),
      })
      setAnnouncement(
        [
          text,
          rateText,
          differences.length
            ? 'The saved shares differ from the preview.'
            : null,
        ]
          .filter(Boolean)
          .join(' '),
      )
      // The next draft starts from the page as it is NOW, not as it was
      // when this save was sent: midnight may have passed meanwhile (#65).
      setDraft({ ...defaultDraft(latestCtx.current, args.p_category_id) })
      dateDefaulted.current = true
      splitDefaulted.current = true
      setErrors({})
      setFormMessage(null)
      setStale(false)
      setDetailsOpen(false)
    },
    [ctx, focusField, setUnconfirmed],
  )

  const send = useCallback(
    async (plan: SendPlan) => {
      if (plan.kind !== 'send' || inFlight.current) return
      const { args } = plan
      const previewed = draftPreview(draftFromRequest(args, ctx), ctx)
      // What the preview converted to, for this exact request (a retry of
      // a stored one has none: nothing to compare).
      const previewedConverted =
        !plan.retry && rate?.kind === 'foreign' ? rate.converted : null
      inFlight.current = true
      setSaving(true)
      setConfirmingNew(false)
      setFormMessage(null)
      setNotice(null)
      // Remembered before sending: a reload mid-flight still knows it.
      writeUnconfirmed({
        userId: ctx.userId,
        args,
        sentAt: new Date().toISOString(),
      })
      setUnconfirmed(args)
      edited.current = false
      // The draft now mirrors a stored request: its date is that request's
      // and must not drift (an untouched Try again resends it as stored).
      // Only a fresh draft after a save defaults it again.
      dateDefaulted.current = false
      splitDefaulted.current = false
      setPending((rows) => [
        ...rows.filter((r) => r.requestId !== args.p_request_id),
        { requestId: args.p_request_id, args, state: 'saving' },
      ])
      setAnnouncement('Saving…')
      let outcome: SaveOutcome
      try {
        outcome = await saveExpenseAction(ctx.userId, args)
      } catch {
        // The request itself failed (offline, aborted, the server went
        // away): no answer, so it may have committed.
        outcome = { status: 'unknown' }
      }
      inFlight.current = false
      setSaving(false)
      // A guest's change counts toward the save nudge (#18 part C).
      if (outcome.status === 'saved') {
        noteLedgerChange(ctx.userId, args.p_request_id)
      }
      settle(args, outcome, previewed, previewedConverted, plan.retry)
      // Closed while saving: the user is elsewhere, leave focus alone.
      if (outcome.status === 'saved' && openRef.current && live.current) {
        close()
      }
    },
    [ctx, settle, close, setUnconfirmed, rate],
  )

  const build = useCallback(
    (requestId: string) => toRequest(draft, ctx, requestId),
    [draft, ctx],
  )

  /** Validate the draft; on a problem, show it and focus it. */
  const check = useCallback((): boolean => {
    const found = validateDraft(draft, ctx, rate)
    const first = firstErrorField(found)
    if (!first) return true
    setErrors(found)
    setFormMessage(null)
    focusField(first)
    return false
  }, [draft, ctx, focusField, rate])

  const submit = useCallback(() => {
    if (inFlight.current) return
    // Try again, untouched: send the stored request exactly, without
    // checking it against the group as it is now. The server replays it
    // before any membership or category check if it committed, and judges
    // it itself if it didn't.
    if (unconfirmed && !edited.current) {
      void send({ kind: 'send', args: unconfirmed, retry: true })
      return
    }
    if (!check()) return
    const plan = planSend(build, unconfirmed, newId)
    if (plan.kind === 'confirm-new') {
      setConfirmingNew(true)
      setAnnouncement(
        'Not saved yet. Your earlier save may have gone through: confirm before saving as a new expense.',
      )
      return
    }
    void send(plan)
  }, [check, build, unconfirmed, send])

  /**
   * "Save as a new expense": checked again from scratch, since the draft
   * is whatever it is now. Back to the original payload → that's a retry
   * of the same request, not a new one.
   */
  const confirmNew = useCallback(() => {
    if (inFlight.current) return
    setConfirmingNew(false)
    if (!check()) return
    const plan = planSend(build, unconfirmed, newId)
    if (plan.kind === 'send') {
      void send(plan)
      return
    }
    // The user gave the earlier request up (the prompt warned it may have
    // gone through): retire its record and its row, then send the new one.
    const old = plan.unconfirmed.p_request_id
    clearUnconfirmed(ctx.userId, ctx.groupId, old)
    setPending((rows) => rows.filter((r) => r.requestId !== old))
    void send(planNew(build, newId))
  }, [check, build, unconfirmed, send, ctx.userId, ctx.groupId])

  const discardUnconfirmed = useCallback(() => {
    if (unconfirmed) {
      clearUnconfirmed(ctx.userId, ctx.groupId, unconfirmed.p_request_id)
    }
    setUnconfirmed(null)
    setConfirmingNew(false)
    setPending((rows) => rows.filter((r) => r.state !== 'unknown'))
    setNotice(null)
    setFormMessage(null)
  }, [ctx.userId, ctx.groupId, unconfirmed, setUnconfirmed])

  const refreshGroup = useCallback(() => {
    setStale(false)
    setErrors({})
    setFormMessage(null)
    router.refresh()
  }, [router])

  const api: EntryApi = {
    ctx,
    isOpen,
    open,
    close,
    draft,
    setField,
    setSplitType,
    errors,
    formMessage,
    saving,
    unconfirmed,
    confirmingNew,
    submit,
    confirmNew,
    cancelNew: () => setConfirmingNew(false),
    discardUnconfirmed,
    stale,
    refreshGroup,
    detailsOpen,
    setDetailsOpen,
    splitOpen,
    setSplitOpen,
    focusRequest,
    preview: draftPreview(draft, ctx),
    rate,
    pending: visiblePending,
    notice,
    dismissNotice: () => setNotice(null),
    announcement,
  }

  return (
    <EntryContextReact.Provider value={api}>
      {children}
      {/* Always in the page, outside the sheet: announced even after it
          closes. */}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </EntryContextReact.Provider>
  )
}

/** Shown (laid out) and not inert: focus() would actually land there. */
function canFocus(el: HTMLElement | null): el is HTMLElement {
  return Boolean(el && el.getClientRects().length > 0 && !el.closest('[inert]'))
}
