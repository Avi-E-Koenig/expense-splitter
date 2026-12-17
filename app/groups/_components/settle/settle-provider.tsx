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
import { recordSettlementAction } from '@/app/groups/[id]/settle-actions'
import { planNew, planSend, type SendPlan } from '@/lib/ledger/requests'
import { settledMessage, settledRateNote } from '@/lib/settlements/announce'
import { mayReplaceEditor, useEditLock } from '../edit/edit-lock'
import { rateView, type RateView } from '@/lib/fx/quote'
import { useFxQuote } from '../fx/use-fx-quote'
import { focusInAnotherSheet } from '../sheet-focus'
import {
  defaultSettleDraft,
  firstSettleError,
  settleAmountMinor,
  settleCurrency,
  settleDraftFromRequest,
  settleFingerprint,
  settleShortcuts,
  suggestedAmount,
  toSettleRequest,
  validateSettleDraft,
  type SettleErrors,
  type Shortcut,
} from '@/lib/settlements/draft'
import { settleSettles } from '@/lib/settlements/outcome'
import {
  clearUnconfirmedSettlement,
  readUnconfirmedSettlement,
  writeUnconfirmedSettlement,
} from '@/lib/settlements/storage'
import type {
  RecordSettlementArgs,
  SettleContext,
  SettleDraft,
  SettleField,
  SettleOutcome,
} from '@/lib/settlements/types'

/**
 * ?add=settlement opens the form; settleFrom/settleTo pick the pair
 * (optional). Not from/to: those are the dashboard's date filters (#14).
 */
export const SETTLE_VALUE = 'settlement'
const ADD_PARAM = 'add'
export const FROM_PARAM = 'settleFrom'
export const TO_PARAM = 'settleTo'
/** A suggestion's amount (#26), minor units: validated before any use. */
export const AMOUNT_PARAM = 'settleAmount'
/** The always-present "Record a payment" button: focus falls back to it. */
export const RECORD_BUTTON_ID = 'record-payment-button'

/** A settlement the activity list shows before the server's data has it. */
export interface PendingSettlement {
  requestId: string
  args: RecordSettlementArgs
  /** saving: sent; unknown: no answer; saved: waiting for the refresh. */
  state: 'saving' | 'unknown' | 'saved'
  settlementId?: string
  /** The ledger revision it produced (a replay: the original's). */
  revision?: string
}

export type SettleNotice =
  | {
      kind: 'saved'
      text: string
      /** The rate moved between the preview and the save (#12). */
      rateNote?: string
    }
  | { kind: 'unknown' }
  | {
      kind: 'rejected'
      text: string
      /** The field the refusal named: editing it makes the notice obsolete. */
      field?: SettleField
    }

interface SettleApi {
  ctx: SettleContext
  shortcuts: Map<string, Shortcut>
  isOpen: boolean
  /** Open the form, for a pair or blank; `invoker` gets focus back. */
  open: (
    pair?: { fromId: string; toId: string; amount?: bigint } | null,
    invoker?: HTMLElement | null,
  ) => void
  close: () => void
  draft: SettleDraft
  setField: <K extends keyof SettleDraft>(
    field: K,
    value: SettleDraft[K],
  ) => void
  /** The payment's rate (#12): identity for the group's currency. */
  rate: RateView
  errors: SettleErrors
  formMessage: string | null
  saving: boolean
  unconfirmed: RecordSettlementArgs | null
  /** The draft changed after an unconfirmed send: ask before a new id. */
  confirmingNew: boolean
  submit: () => void
  confirmNew: () => void
  cancelNew: () => void
  discardUnconfirmed: () => void
  stale: boolean
  refreshGroup: () => void
  focusRequest: { field: SettleField; seq: number } | null
  pending: PendingSettlement[]
  notice: SettleNotice | null
  dismissNotice: () => void
}

const SettleReact = createContext<SettleApi | null>(null)

export function useSettle(): SettleApi {
  const api = useContext(SettleReact)
  if (!api) throw new Error('useSettle outside SettleProvider')
  return api
}

/** Null outside a SettleProvider (a page that can't record payments). */
export function useSettleIfAny(): SettleApi | null {
  return useContext(SettleReact)
}

const newId = () => crypto.randomUUID()

interface ProviderProps {
  ctx: SettleContext
  knownSettlementIds: readonly string[]
  /** The snapshot's groups.ledger_revision (decimal string). */
  ledgerRevision: string
  children: ReactNode
}

/**
 * The settle-up state for one group page, held above the sheet so a
 * payment keeps going (and is announced) after the sheet closes. The same
 * at-most-once rules as the add-expense form (lib/ledger/requests.ts):
 * one request id per payment, an unanswered one retried unchanged, a
 * changed one only sent as new after the user confirms.
 *
 * Keyed by user + group: another group or user starts from fresh state.
 */
export function SettleProvider(props: ProviderProps) {
  return (
    <SettleState key={`${props.ctx.userId}:${props.ctx.groupId}`} {...props} />
  )
}

function SettleState({
  ctx,
  knownSettlementIds,
  ledgerRevision,
  children,
}: ProviderProps) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const isOpen = params.get(ADD_PARAM) === SETTLE_VALUE
  const urlFrom = params.get(FROM_PARAM) ?? ''
  const urlTo = params.get(TO_PARAM) ?? ''
  const urlAmount = params.get(AMOUNT_PARAM)
  const openRef = useRef(isOpen)
  useEffect(() => {
    openRef.current = isOpen
  }, [isOpen])

  const [draft, setDraft] = useState<SettleDraft>(() =>
    defaultSettleDraft(ctx, '', ''),
  )
  const [errors, setErrors] = useState<SettleErrors>({})
  const [formMessage, setFormMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<RecordSettlementArgs | null>(
    null,
  )
  const unconfirmedRef = useRef(unconfirmed)
  useEffect(() => {
    unconfirmedRef.current = unconfirmed
  }, [unconfirmed])
  const [confirmingNew, setConfirmingNew] = useState(false)
  const [stale, setStale] = useState(false)
  const [focusRequest, setFocusRequest] =
    useState<SettleApi['focusRequest']>(null)
  const [pending, setPending] = useState<PendingSettlement[]>([])
  const [notice, setNotice] = useState<SettleNotice | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const invoker = useRef<string | null>(null)
  const inFlight = useRef(false)
  // Whether the user edited the draft since a send went unconfirmed.
  const edited = useRef(false)
  // Whether the user typed an amount: until then it follows the pair's cap.
  const amountEdited = useRef(false)
  // Whether the date is still the default (today): only then does it
  // follow a change of "today" (the browser's date, or midnight).
  const dateDefaulted = useRef(true)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  // After mount (localStorage is client-only): a payment a previous visit
  // sent without an answer.
  useEffect(() => {
    const stored = readUnconfirmedSettlement(ctx.userId, ctx.groupId)
    if (!stored) return
    /* eslint-disable react-hooks/set-state-in-effect -- one-time restore
       from storage, which the server render can't see */
    // The ref now, not after the re-render: the pair effect below runs in
    // this same pass and must see it (a reload on a shortcut URL).
    unconfirmedRef.current = stored.args
    setDraft(settleDraftFromRequest(stored.args, ctx))
    amountEdited.current = true
    dateDefaulted.current = false
    setUnconfirmed(stored.args)
    setPending([
      {
        requestId: stored.args.p_request_id,
        args: stored.args,
        state: 'unknown',
      },
    ])
    setNotice({ kind: 'unknown' })
    /* eslint-enable react-hooks/set-state-in-effect */
    // Once: keyed by user + group, so another one remounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Opening for a pair (a row's shortcut, or a URL with from/to): a fresh
  // draft for it, its amount the pair's cap. Opening without one (the
  // general button, Review, Fix it) keeps the draft as it is. Never over
  // an unconfirmed payment: that has to be retried or discarded first.
  const pair =
    isOpen && (urlFrom || urlTo) ? `${urlFrom}|${urlTo}|${urlAmount}` : null
  // The draft a pair starts from: the URL's suggested amount if it is
  // still valid for THIS pair and the live balances, else the cap.
  const prefill = useCallback(
    (fromId: string, toId: string) =>
      defaultSettleDraft(
        ctx,
        fromId,
        toId,
        fromId === urlFrom && toId === urlTo
          ? suggestedAmount(ctx, fromId, toId, urlAmount)
          : null,
      ),
    [ctx, urlFrom, urlTo, urlAmount],
  )
  useEffect(() => {
    // The in-memory state, not storage: storage may be unavailable (private
    // mode) or cleared by another tab while this one still holds the
    // request its Try again would send.
    if (pair === null || inFlight.current || unconfirmedRef.current) return
    setDraft(prefill(urlFrom, urlTo))
    amountEdited.current = false
    dateDefaulted.current = true
    edited.current = false
    setErrors({})
    setFormMessage(null)
    setConfirmingNew(false)
    // A refusal's "Fix it" would reopen this new draft, not the refused one.
    setNotice((n) => (n?.kind === 'rejected' ? null : n))
    // Only when the pair (or open state) changes, not on every ctx render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair])

  // New balances (a refresh): an amount the user didn't type follows the
  // pair's new cap.
  useEffect(() => {
    if (inFlight.current || unconfirmed) return
    setDraft((d) => {
      // A foreign payment has no prefill: "in full" is the group
      // currency's (docs/fx.md §6).
      const next =
        amountEdited.current || settleCurrency(d, ctx) !== ctx.currency
          ? d
          : { ...d, amount: prefill(d.fromId, d.toId).amount }
      return next.amount === d.amount ? d : next
    })
  }, [prefill, unconfirmed, ctx])

  useEffect(() => {
    if (!dateDefaulted.current) return
    setDraft((d) =>
      d.occurredOn === ctx.today ? d : { ...d, occurredOn: ctx.today },
    )
  }, [ctx.today])

  // Reconcile pending rows with the server's data (by id, or revision).
  const known = useMemo(() => new Set(knownSettlementIds), [knownSettlementIds])
  const snapshotRevision = useMemo(
    () => (/^\d+$/.test(ledgerRevision) ? BigInt(ledgerRevision) : null),
    [ledgerRevision],
  )
  const isDone = useCallback(
    (p: PendingSettlement) =>
      p.state === 'saved' &&
      ((p.settlementId !== undefined && known.has(p.settlementId)) ||
        (p.revision !== undefined &&
          snapshotRevision !== null &&
          snapshotRevision >= BigInt(p.revision))),
    [known, snapshotRevision],
  )
  const visiblePending = useMemo(
    () => pending.filter((p) => !isDone(p)),
    [pending, isDone],
  )
  useEffect(() => {
    if (!pending.some(isDone)) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prune what the server's data now has
    setPending((rows) => rows.filter((p) => !isDone(p)))
  }, [pending, isDone])

  const urlWith = useCallback(
    (
      pairTo: { fromId: string; toId: string; amount?: bigint } | null | false,
    ) => {
      const next = new URLSearchParams(params.toString())
      next.delete(FROM_PARAM)
      next.delete(TO_PARAM)
      next.delete(AMOUNT_PARAM)
      if (pairTo === false) {
        next.delete(ADD_PARAM)
      } else {
        next.set(ADD_PARAM, SETTLE_VALUE)
        // One sheet at a time: recording a payment closes an edit (#11).
        next.delete('edit')
        if (pairTo) {
          next.set(FROM_PARAM, pairTo.fromId)
          next.set(TO_PARAM, pairTo.toId)
          if (pairTo.amount !== undefined && pairTo.amount > 0n) {
            next.set(AMOUNT_PARAM, pairTo.amount.toString())
          }
        }
      }
      const q = next.toString()
      return q ? `${pathname}?${q}` : pathname
    },
    [params, pathname],
  )

  const editLock = useEditLock()
  const open = useCallback<SettleApi['open']>(
    (pairTo, from) => {
      // Opening closes the editor: not while its save is pending (#11).
      if (!mayReplaceEditor(editLock)) return
      invoker.current = from?.id || null
      // push: Back closes the form.
      router.push(urlWith(pairTo ?? null), { scroll: false })
    },
    [router, urlWith, editLock],
  )

  // Focus goes back once the sheet has closed (the URL says so).
  const focusAfterClose = useRef<string | null>(null)
  useEffect(() => {
    if (isOpen || !focusAfterClose.current) return
    const wanted = document.getElementById(focusAfterClose.current)
    focusAfterClose.current = null
    // Another sheet opened before this close landed: it has focus.
    if (focusInAnotherSheet('settle')) return
    // A row's button is gone once its member is square: the general one.
    const target = canFocus(wanted)
      ? wanted
      : document.getElementById(RECORD_BUTTON_ID)
    target?.focus()
  }, [isOpen])

  const close = useCallback(() => {
    focusAfterClose.current = invoker.current || RECORD_BUTTON_ID
    // replace: closing never leaves an entry that Back would reopen.
    router.replace(urlWith(false), { scroll: false })
  }, [router, urlWith])

  const setField = useCallback(
    <K extends keyof SettleDraft>(field: K, value: SettleDraft[K]) => {
      if (inFlight.current) return
      edited.current = true
      if (field === 'amount') amountEdited.current = true
      if (field === 'occurredOn') dateDefaulted.current = false
      setDraft((d) => {
        const next = { ...d, [field]: value }
        // Another currency (#12): a rate typed for the old one means
        // nothing, and an untouched amount follows: the cap in the group's
        // currency, empty in another (no "in full" there, §6).
        if (field === 'currency') next.manualRate = ''
        if (
          (field === 'fromId' || field === 'toId' || field === 'currency') &&
          !amountEdited.current
        ) {
          next.amount =
            settleCurrency(next, ctx) === ctx.currency
              ? prefill(next.fromId, next.toId).amount
              : ''
        }
        return next
      })
      setConfirmingNew(false)
      // The amount, the currency and the rate are checked together, and
      // against the pair's balance: "no payment fits" (on the currency)
      // depends on the rate and the pair, so either clears it.
      const key: SettleField = field === 'manualRate' ? 'rate' : field
      const stale: SettleField[] =
        key === 'currency' || key === 'rate'
          ? ['currency', 'amount', 'rate']
          : key === 'amount'
            ? ['amount', 'rate']
            : key === 'fromId' || key === 'toId'
              ? [key, 'amount', 'currency']
              : [key]
      setErrors((e) =>
        stale.some((k) => e[k])
          ? { ...e, ...Object.fromEntries(stale.map((k) => [k, undefined])) }
          : e,
      )
      // The refusal those errors came from is obsolete with them: closing
      // the sheet must not bring its "Not recorded … Fix it" back.
      setNotice((n) =>
        n?.kind === 'rejected' && n.field && stale.includes(n.field) ? null : n,
      )
    },
    [prefill, ctx],
  )

  // The payment's rate (#12): fx_pair's market pair while the sheet is
  // open on a foreign currency, or the typed rate.
  const currency = settleCurrency(draft, ctx)
  const quote = useFxQuote(currency, ctx.currency, isOpen)
  const minor = settleAmountMinor(draft, ctx)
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

  const focusField = useCallback((field: SettleField) => {
    setFocusRequest((r) => ({ field, seq: (r?.seq ?? 0) + 1 }))
  }, [])

  const settle = useCallback(
    (
      args: RecordSettlementArgs,
      outcome: SettleOutcome,
      previewedConverted: bigint | null,
      retry: boolean,
    ) => {
      if (outcome.status === 'unknown' || !settleSettles(outcome, retry)) {
        setPending((rows) =>
          rows.map((r) =>
            r.requestId === args.p_request_id ? { ...r, state: 'unknown' } : r,
          ),
        )
        setNotice({ kind: 'unknown' })
        if (outcome.status === 'rejected') {
          setFormMessage(
            `The retry failed: ${outcome.message} Your earlier payment is still unconfirmed (it may have been recorded), so it's kept: try again once that's sorted, or discard it.`,
          )
          setAnnouncement(
            `The retry failed. ${outcome.message} The earlier payment is still unconfirmed.`,
          )
        } else {
          setFormMessage(
            "We couldn't confirm the payment. Try again: it sends the same payment, so it won't be recorded twice.",
          )
          setAnnouncement('The payment could not be confirmed.')
        }
        return
      }
      clearUnconfirmedSettlement(ctx.userId, ctx.groupId, args.p_request_id)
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
        setNotice({
          kind: 'rejected',
          text: outcome.message,
          ...(outcome.field && { field: outcome.field }),
        })
        setAnnouncement(`Not recorded. ${outcome.message}`)
        return
      }
      const result = outcome.result
      setPending((rows) =>
        rows.map((r) =>
          r.requestId === args.p_request_id
            ? {
                ...r,
                state: 'saved',
                settlementId: result.settlement_id,
                revision: result.ledger_revision,
              }
            : r,
        ),
      )
      const text = settledMessage(result, ctx)
      // The rate can move between the preview and the save: say what was
      // recorded (docs/fx.md §7), as the expense form does.
      const rateNote = settledRateNote(result, ctx, previewedConverted)
      setNotice({ kind: 'saved', text, ...(rateNote && { rateNote }) })
      setAnnouncement(rateNote ? `${text} ${rateNote}` : text)
      setDraft(defaultSettleDraft(ctx, '', ''))
      amountEdited.current = false
      dateDefaulted.current = true
      setErrors({})
      setFormMessage(null)
      setStale(false)
    },
    [ctx, focusField],
  )

  const send = useCallback(
    async (plan: SendPlan<RecordSettlementArgs>) => {
      if (plan.kind !== 'send' || inFlight.current) return
      const { args } = plan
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
      writeUnconfirmedSettlement({
        userId: ctx.userId,
        args,
        sentAt: new Date().toISOString(),
      })
      setUnconfirmed(args)
      edited.current = false
      // The draft now mirrors a stored request: its date must not drift.
      dateDefaulted.current = false
      setPending((rows) => [
        ...rows.filter((r) => r.requestId !== args.p_request_id),
        { requestId: args.p_request_id, args, state: 'saving' },
      ])
      setAnnouncement('Recording the payment…')
      let outcome: SettleOutcome
      try {
        outcome = await recordSettlementAction(ctx.userId, args, ctx.locale)
      } catch {
        // No answer at all: it may have committed.
        outcome = { status: 'unknown' }
      }
      inFlight.current = false
      setSaving(false)
      // A guest's change counts toward the save nudge (#18 part C).
      if (outcome.status === 'saved') {
        noteLedgerChange(ctx.userId, args.p_request_id)
      }
      settle(args, outcome, previewedConverted, plan.retry)
      if (outcome.status === 'saved' && openRef.current && live.current) {
        close()
      }
    },
    [ctx, settle, close, rate],
  )

  const build = useCallback(
    (requestId: string) => toSettleRequest(draft, ctx, requestId),
    [draft, ctx],
  )

  const check = useCallback((): boolean => {
    const found = validateSettleDraft(draft, ctx, rate)
    const first = firstSettleError(found)
    if (!first) return true
    setErrors(found)
    setFormMessage(null)
    focusField(first)
    return false
  }, [draft, ctx, focusField, rate])

  const submit = useCallback(() => {
    if (inFlight.current) return
    // Try again, untouched: the stored request exactly, unchecked against
    // today's balances. The server replays it if it committed.
    if (unconfirmed && !edited.current) {
      void send({ kind: 'send', args: unconfirmed, retry: true })
      return
    }
    if (!check()) return
    const plan = planSend(build, unconfirmed, newId, settleFingerprint)
    if (plan.kind === 'confirm-new') {
      setConfirmingNew(true)
      setAnnouncement(
        'Not recorded yet. Your earlier payment may have been recorded: confirm before recording a new one.',
      )
      return
    }
    void send(plan)
  }, [check, build, unconfirmed, send])

  const confirmNew = useCallback(() => {
    if (inFlight.current) return
    setConfirmingNew(false)
    if (!check()) return
    const plan = planSend(build, unconfirmed, newId, settleFingerprint)
    if (plan.kind === 'send') {
      void send(plan)
      return
    }
    const old = plan.unconfirmed.p_request_id
    clearUnconfirmedSettlement(ctx.userId, ctx.groupId, old)
    setPending((rows) => rows.filter((r) => r.requestId !== old))
    void send(planNew(build, newId))
  }, [check, build, unconfirmed, send, ctx.userId, ctx.groupId])

  const discardUnconfirmed = useCallback(() => {
    if (unconfirmed) {
      clearUnconfirmedSettlement(
        ctx.userId,
        ctx.groupId,
        unconfirmed.p_request_id,
      )
    }
    setUnconfirmed(null)
    setConfirmingNew(false)
    setPending((rows) => rows.filter((r) => r.state !== 'unknown'))
    setNotice(null)
    setFormMessage(null)
  }, [ctx.userId, ctx.groupId, unconfirmed])

  const refreshGroup = useCallback(() => {
    setStale(false)
    setErrors({})
    setFormMessage(null)
    router.refresh()
  }, [router])

  const shortcuts = useMemo(() => settleShortcuts(ctx), [ctx])

  const api: SettleApi = {
    ctx,
    shortcuts,
    isOpen,
    open,
    close,
    draft,
    setField,
    rate,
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
    focusRequest,
    pending: visiblePending,
    notice,
    dismissNotice: () => setNotice(null),
  }

  return (
    <SettleReact.Provider value={api}>
      {children}
      {/* Outside the sheet: announced even after it closes. */}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </SettleReact.Provider>
  )
}

/** Shown (laid out) and not inert: focus() would actually land there. */
function canFocus(el: HTMLElement | null): el is HTMLElement {
  return Boolean(el && el.getClientRects().length > 0 && !el.closest('[inert]'))
}
