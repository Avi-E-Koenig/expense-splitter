'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { currencyName, formatRate, freshnessText } from '@/lib/fx/display'
import { money } from '@/lib/dashboard/present'
import {
  REBASE_CAP,
  rebaseSettles,
  type RebaseOutcome,
  type RebasePlan,
  type RebaseRejection,
} from '@/lib/groups/rebase'
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/lib/money/currencies'
import { confirmRebaseAction, previewRebaseAction } from '../../rebase-actions'
import { card, FieldError, input, primary, secondary, UNCONFIRMED } from './ui'

/** A net with its sign: "+$6.00", "−$3.00", "$0.00". */
function signed(n: bigint, currency: CurrencyCode, locale: string): string {
  const sign = n > 0n ? '+' : n < 0n ? '−' : ''
  return `${sign}${money(n, currency, locale)}`
}

type ManualRate = { from: CurrencyCode; to: CurrencyCode; text: string }
type OpenRequest = {
  id: string
  key: string
  epoch: number
  /** A preview since showed the group still at this epoch. */
  checked: boolean
}
type FocusTarget = 'rate' | 'preview' | 'done' | 'error'

/**
 * The owner's currency change once the group has money (#20, docs/fx.md
 * §9): pick a currency, preview (one rate, every member's balance now and
 * after), then confirm. Stored rows never change; every amount is
 * converted when it is read.
 *
 * - A typed rate is offered only when the market pair is outdated or
 *   missing (required when missing), as the RPC allows.
 * - Balances that rounding would reopen are listed before the confirm;
 *   the owner may still go ahead (Avi's decision).
 * - A confirm against a preview the group has moved past is refused by the
 *   database; the form says so and previews again by itself.
 * - An unconfirmed confirm keeps its request id, so a retry replays it
 *   instead of applying a second change.
 */
export function CurrencyRebase({
  userId,
  groupId,
  currency,
  members,
  rebasesUsed,
  locale,
}: {
  userId: string
  groupId: string
  currency: CurrencyCode
  members: { id: string; name: string }[]
  rebasesUsed: number
  locale: string
}) {
  const id = useId()
  const fid = (f: string) => `${id}-${f}`
  const router = useRouter()
  // The group's currency as last known: the page's, or newer from the
  // server (a preview, or a refusal that read the group again).
  const [source, setSource] = useState<CurrencyCode>(currency)
  const [seenProp, setSeenProp] = useState(currency)
  if (seenProp !== currency) {
    setSeenProp(currency)
    setSource(currency)
  }
  const choices = SUPPORTED_CURRENCIES.filter((c) => c !== source)
  const [picked, setPicked] = useState<CurrencyCode>(choices[0]!)
  // After a change the group's currency may be the one still picked.
  const target = picked === source ? choices[0]! : picked
  // A typed rate belongs to one pair: it is dropped whenever the group's
  // currency or the target is no longer that pair (GPT #150, item 1).
  const [typed, setTyped] = useState<ManualRate | null>(null)
  const manual =
    typed && typed.from === source && typed.to === target ? typed : null
  const [manualRequired, setManualRequired] = useState(false)
  const [plan, setPlan] = useState<{ plan: RebasePlan; at: Date } | null>(null)
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null)
  const [refusal, setRefusal] = useState<RebaseRejection | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [announce, setAnnounce] = useState('')
  const [done, setDone] = useState<string | null>(null)
  // A refused confirm the form recovers from by itself (a stale preview):
  // said on its own, whatever the new preview then shows.
  const [notice, setNotice] = useState('')
  // An unconfirmed confirm: its id, the exact arguments it carried and the
  // epoch it was for. Only an identical retry reuses the id; any other
  // confirm needs a preview made since, which tells whether it landed.
  const openRequest = useRef<OpenRequest | null>(null)
  const rateInput = useRef<HTMLInputElement>(null)
  const previewHeading = useRef<HTMLHeadingElement>(null)
  const doneLine = useRef<HTMLParagraphElement>(null)
  const errorLine = useRef<HTMLParagraphElement>(null)
  // Focus moves after the render that shows its target.
  const [focus, setFocus] = useState<{ to: FocusTarget; n: number } | null>(
    null,
  )
  const moveFocus = (to: FocusTarget) =>
    setFocus((f) => ({ to, n: (f?.n ?? 0) + 1 }))
  useEffect(() => {
    if (!focus) return
    const el = {
      rate: rateInput,
      preview: previewHeading,
      done: doneLine,
      error: errorLine,
    }[focus.to].current
    el?.focus()
  }, [focus])

  const exhausted = rebasesUsed >= REBASE_CAP
  const name = (memberId: string) =>
    members.find((m) => m.id === memberId)?.name ?? 'A former member'

  function changed() {
    setDone(null)
    setNotice('')
    setPlan(null)
    setRefusal(null)
    setAnnounce('')
  }

  function openRate(from: CurrencyCode, to: CurrencyCode) {
    setTyped({ from, to, text: '' })
  }

  function refuse(outcome: RebaseRejection) {
    setRefusal(outcome)
    moveFocus(outcome.rateField ? 'rate' : 'error')
  }

  async function preview(
    opts: { manual?: null; note?: string; focusPreview?: boolean } = {},
  ): Promise<void> {
    const rate = opts.manual === null ? null : manual
    if (rate && rate.text.trim() === '') {
      refuse({
        status: 'rejected',
        code: 'RATE_EMPTY',
        rateField: true,
        message: 'Enter a rate.',
      })
      return
    }
    setBusy('preview')
    setRefusal(null)
    setUnconfirmed(false)
    let outcome: RebaseOutcome
    try {
      outcome = await previewRebaseAction(userId, {
        p_group_id: groupId,
        p_currency: target,
        p_manual_rate: rate ? rate.text.trim() : null,
      })
    } catch {
      outcome = { status: 'unknown' }
    }
    setBusy(null)
    if (outcome.status === 'ok') {
      const p = outcome.plan
      if (p.from !== source) setSource(p.from)
      if (rate && p.from !== rate.from) {
        // The group moved since the rate was typed: it was for another
        // pair. Ask again, for the group's currency now.
        setPlan(null)
        setTyped({ from: p.from, to: p.to, text: '' })
        refuse({
          status: 'rejected',
          code: 'RATE_FOR_OTHER_PAIR',
          rateField: true,
          message: `The group’s currency is now ${p.from}. Enter the rate from ${p.from} again.`,
        })
        return
      }
      const open = openRequest.current
      if (open) {
        if (p.epoch > open.epoch) {
          // The group changed currency: maybe this request, maybe another
          // tab's. Either way its preview is stale now, so the id is done;
          // say what the group is, not who changed it.
          openRequest.current = null
          setDone(`The group’s currency is now ${p.from}.`)
          router.refresh()
        } else {
          // Not changed yet. The same confirm keeps its id (the request
          // may still be in flight); a different one may take a new id,
          // since if this one lands first it makes that one stale.
          open.checked = true
        }
      }
      setPlan({ plan: p, at: new Date() })
      setAnnounce(
        [
          opts.note,
          `Preview ready: ${formatRate(p.from, p.to, p.rate, locale)}.`,
        ]
          .filter(Boolean)
          .join(' '),
      )
      if (opts.focusPreview) moveFocus('preview')
      return
    }
    setPlan(null)
    if (outcome.status === 'unknown') {
      refuse({
        status: 'rejected',
        code: 'UNKNOWN',
        message:
          "The preview couldn't load. Check your connection and try again.",
      })
      return
    }
    const from = outcome.from ?? source
    if (from !== source) setSource(from)
    if (outcome.code === 'MANUAL_RATE_NOT_ALLOWED') {
      // A fresh market rate exists now: drop the typed one and show it.
      setTyped(null)
      setManualRequired(false)
      return preview({
        manual: null,
        note: outcome.message,
        focusPreview: true,
      })
    }
    if (outcome.code === 'FX_RATE_REQUIRED') {
      setManualRequired(true)
      if (!rate || rate.from !== from) openRate(from, target)
    }
    refuse(outcome)
  }

  async function confirm() {
    if (!plan) return
    const p = plan.plan
    const args = {
      p_group_id: groupId,
      p_currency: p.to,
      p_expected_revision: p.ledgerRevision,
      p_snapshot_id: p.source === 'market' ? p.snapshotId : null,
      p_manual_rate: p.source === 'manual' ? p.rate : null,
    }
    const key = JSON.stringify(args)
    const open = openRequest.current
    if (open && open.key !== key && !open.checked) {
      // Not the unconfirmed confirm: find out what became of it first.
      return preview({ focusPreview: true })
    }
    const requestId = open && open.key === key ? open.id : crypto.randomUUID()
    openRequest.current = {
      id: requestId,
      key,
      epoch: p.epoch,
      checked: false,
    }
    setBusy('confirm')
    setRefusal(null)
    setNotice('')
    setUnconfirmed(false)
    let outcome: RebaseOutcome
    try {
      outcome = await confirmRebaseAction(userId, {
        ...args,
        p_request_id: requestId,
      })
    } catch {
      outcome = { status: 'unknown' }
    }
    setBusy(null)
    if (rebaseSettles(outcome)) openRequest.current = null
    if (outcome.status === 'ok') {
      setPlan(null)
      setTyped(null)
      setManualRequired(false)
      setAnnounce('')
      setSource(p.to)
      setDone(`The group’s currency is now ${p.to}.`)
      moveFocus('done')
      router.refresh()
      return
    }
    if (outcome.status === 'unknown') {
      setUnconfirmed(true)
      moveFocus('error')
      return
    }
    if (
      outcome.code === 'REBASE_PREVIEW_STALE' ||
      outcome.code === 'MANUAL_RATE_NOT_ALLOWED'
    ) {
      // Re-read the group and preview the market rate; a typed rate was
      // for the pair as it was and is not sent again.
      setTyped(null)
      setManualRequired(false)
      setNotice(outcome.message)
      router.refresh()
      return preview({ manual: null, focusPreview: true })
    }
    refuse(outcome)
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void preview()
  }

  const p = plan?.plan
  const reopened = p ? p.balances.filter((b) => b.reopened) : []
  const rateError = refusal?.rateField ? refusal.message : undefined
  const formError = refusal && !refusal.rateField ? refusal.message : undefined
  const manualOpen = manual !== null
  const canTypeRate =
    manualRequired || manualOpen || (p?.source === 'market' && p.stale)
  const reopenedText =
    p && reopened.length > 0
      ? `Rounding reopens ${reopened.length} settled ${reopened.length === 1 ? 'balance' : 'balances'}: ${reopened.map((b) => name(b.memberId)).join(', ')}. They will owe or be owed a small amount after the change. You can still change the currency.`
      : ''

  return (
    <section aria-labelledby={fid('title')} className={card}>
      <h2 id={fid('title')} className="text-xl font-semibold">
        Change currency
      </h2>
      <p className="text-sm text-text-secondary">
        Every amount is converted to the new currency when it’s shown. The
        expenses and payments themselves keep the amounts and rates they were
        entered with.
      </p>
      {exhausted ? (
        <p className="text-sm">
          This group has used all {REBASE_CAP} currency changes.
        </p>
      ) : (
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={fid('to')} className="text-sm font-semibold">
              New currency
            </label>
            <select
              id={fid('to')}
              name="to"
              value={target}
              disabled={busy !== null}
              onChange={(e) => {
                setPicked(e.target.value as CurrencyCode)
                setTyped(null)
                setManualRequired(false)
                changed()
              }}
              className={input}
            >
              {choices.map((c) => (
                <option
                  key={c}
                  value={c}
                  aria-label={`${c}, ${currencyName(c, locale)}`}
                >
                  {c}
                </option>
              ))}
            </select>
          </div>

          {canTypeRate && manual && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fid('rate')} className="text-sm font-semibold">
                <span aria-hidden="true">
                  1 {manual.from} = … {manual.to}
                </span>
                <span className="sr-only">
                  Rate: 1 {currencyName(manual.from, locale)} equals how many{' '}
                  {currencyName(manual.to, locale)}
                </span>
              </label>
              <input
                ref={rateInput}
                id={fid('rate')}
                name="rate"
                inputMode="decimal"
                autoComplete="off"
                value={manual.text}
                disabled={busy !== null}
                required={manualRequired}
                onChange={(e) => {
                  setTyped({ ...manual, text: e.target.value })
                  changed()
                }}
                className={input}
                aria-invalid={rateError ? true : undefined}
                aria-describedby={[
                  fid('rate-hint'),
                  rateError ? fid('rate-error') : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              />
              <p id={fid('rate-hint')} className="text-sm text-text-secondary">
                {manualRequired
                  ? 'There’s no market rate for this pair, so enter one.'
                  : 'The market rate is outdated, so you may enter one. It is recorded as a manual rate.'}
              </p>
              <FieldError id={fid('rate-error')} text={rateError} />
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={busy !== null}
              className={p ? secondary : primary}
            >
              {busy === 'preview' ? 'Loading preview…' : 'Preview'}
            </button>
            {canTypeRate && !manualOpen && (
              <button
                type="button"
                className={secondary}
                disabled={busy !== null}
                onClick={() => {
                  openRate(source, target)
                  changed()
                  moveFocus('rate')
                }}
              >
                Enter a rate
              </button>
            )}
          </div>
        </form>
      )}

      {p && plan && (
        <div
          className="space-y-3"
          aria-labelledby={fid('preview')}
          role="group"
        >
          <h3
            ref={previewHeading}
            tabIndex={-1}
            id={fid('preview')}
            className="font-semibold"
          >
            Preview: {p.from} to {p.to}
          </h3>
          <p className="font-mono text-sm">
            <span aria-hidden="true">
              {formatRate(p.from, p.to, p.rate, locale)}
            </span>
            <span className="sr-only">
              1 {currencyName(p.from, locale)} equals {p.rate}{' '}
              {currencyName(p.to, locale)}
            </span>
            {' · '}
            <span>
              {p.source === 'manual'
                ? 'Manual rate'
                : p.providerUpdatedAt
                  ? freshnessText(
                      p.stale ? 'stale' : 'fresh',
                      new Date(p.providerUpdatedAt),
                      plan.at,
                      locale,
                    )
                  : 'Market rate'}
            </span>
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">
                Each member’s balance now and after the change
              </caption>
              <thead>
                <tr className="text-left text-text-secondary">
                  <th scope="col" className="py-1 pr-3 font-semibold">
                    Member
                  </th>
                  <th
                    scope="col"
                    className="py-1 pr-3 text-right font-semibold"
                  >
                    Now ({p.from})
                  </th>
                  <th scope="col" className="py-1 text-right font-semibold">
                    After ({p.to})
                  </th>
                </tr>
              </thead>
              <tbody>
                {p.balances.map((b) => (
                  <tr key={b.memberId} className="border-t border-border">
                    <th
                      scope="row"
                      className="py-1.5 pr-3 text-left font-medium"
                    >
                      {name(b.memberId)}
                      {b.reopened && (
                        <span className="ml-2 rounded-sm border border-warning px-1.5 py-0.5 text-xs font-normal">
                          Was settled
                        </span>
                      )}
                    </th>
                    <td className="py-1.5 pr-3 text-right font-mono">
                      {signed(b.oldNet, p.from, locale)}
                    </td>
                    <td className="py-1.5 text-right font-mono">
                      {signed(b.newNet, p.to, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Mounted before any preview, so the warning is announced when it
          fills; it also describes the confirm. */}
      <p
        role="alert"
        id={fid('reopened')}
        className={
          reopenedText
            ? 'rounded-md border border-warning p-3 text-sm'
            : 'sr-only'
        }
      >
        {reopenedText}
      </p>

      {p && plan && (
        <div className="space-y-3">
          <p id={fid('left')} className="text-sm text-text-secondary">
            {p.rebasesLeft === 0
              ? 'This will be the group’s last currency change.'
              : `You can change the currency ${p.rebasesLeft} more ${p.rebasesLeft === 1 ? 'time' : 'times'} after this.`}
          </p>
          <button
            type="button"
            className={primary}
            disabled={busy !== null}
            aria-describedby={[reopenedText ? fid('reopened') : '', fid('left')]
              .filter(Boolean)
              .join(' ')}
            onClick={() => void confirm()}
          >
            {busy === 'confirm' ? 'Changing…' : `Change to ${p.to}`}
          </button>
        </div>
      )}

      <p
        ref={errorLine}
        tabIndex={-1}
        role="alert"
        className="text-sm text-error empty:sr-only"
      >
        {unconfirmed ? UNCONFIRMED : (formError ?? '')}
      </p>
      {/* The rate field's error, announced (the visible one under the
          field only describes it). */}
      <p role="alert" className="sr-only">
        {rateError ?? ''}
      </p>
      <p role="status" className="text-sm empty:sr-only">
        {notice}
      </p>
      <p role="status" className="sr-only">
        {announce}
      </p>
      <p
        ref={doneLine}
        tabIndex={-1}
        role="status"
        className="text-sm empty:sr-only"
      >
        {done ?? ''}
      </p>
    </section>
  )
}
