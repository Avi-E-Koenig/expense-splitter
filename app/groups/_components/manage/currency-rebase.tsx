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
  const choices = SUPPORTED_CURRENCIES.filter((c) => c !== currency)
  const [picked, setPicked] = useState<CurrencyCode>(choices[0]!)
  // After a change the group's currency may be the one still picked.
  const target = picked === currency ? choices[0]! : picked
  const [manual, setManual] = useState('')
  const [manualOpen, setManualOpen] = useState(false)
  const [manualRequired, setManualRequired] = useState(false)
  const [plan, setPlan] = useState<{ plan: RebasePlan; at: Date } | null>(null)
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null)
  const [refusal, setRefusal] = useState<RebaseRejection | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [announce, setAnnounce] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const openRequest = useRef<string | null>(null)
  const rateInput = useRef<HTMLInputElement>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)
  // Focus the rate input once it is rendered (it may appear with the
  // refusal that asks for it).
  const [focusRate, setFocusRate] = useState(0)
  useEffect(() => {
    if (focusRate > 0) rateInput.current?.focus()
  }, [focusRate])

  const exhausted = rebasesUsed >= REBASE_CAP
  const name = (memberId: string) =>
    members.find((m) => m.id === memberId)?.name ?? 'A former member'

  function changed() {
    setDone(null)
    setPlan(null)
    setRefusal(null)
    setAnnounce('')
  }

  async function preview(opts: { manual?: string | null; note?: string } = {}) {
    const typed =
      opts.manual !== undefined
        ? opts.manual
        : manualOpen
          ? manual.trim()
          : null
    if (manualOpen && typed === '') {
      setRefusal({
        status: 'rejected',
        code: 'RATE_EMPTY',
        rateField: true,
        message: 'Enter a rate.',
      })
      rateInput.current?.focus()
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
        p_manual_rate: typed || null,
      })
    } catch {
      outcome = { status: 'unknown' }
    }
    setBusy(null)
    if (outcome.status === 'ok') {
      const p = outcome.plan
      setPlan({ plan: p, at: new Date() })
      const reopened = p.balances.filter((b) => b.reopened).length
      setAnnounce(
        [
          opts.note,
          `Preview ready: ${formatRate(p.from, p.to, p.rate, locale)}.`,
          reopened > 0
            ? `Rounding reopens ${reopened} settled ${reopened === 1 ? 'balance' : 'balances'}.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      )
      return
    }
    setPlan(null)
    if (outcome.status === 'unknown') {
      setRefusal({
        status: 'rejected',
        code: 'UNKNOWN',
        message:
          "The preview couldn't load. Check your connection and try again.",
      })
      return
    }
    if (outcome.code === 'FX_RATE_REQUIRED') {
      setManualRequired(true)
      setManualOpen(true)
      setFocusRate((n) => n + 1)
    }
    setRefusal(outcome)
  }

  async function confirm() {
    if (!plan) return
    const p = plan.plan
    const requestId = openRequest.current ?? crypto.randomUUID()
    openRequest.current = requestId
    setBusy('confirm')
    setRefusal(null)
    setUnconfirmed(false)
    let outcome: RebaseOutcome
    try {
      outcome = await confirmRebaseAction(userId, {
        p_group_id: groupId,
        p_request_id: requestId,
        p_currency: p.to,
        p_expected_revision: p.ledgerRevision,
        p_snapshot_id: p.source === 'market' ? p.snapshotId : null,
        p_manual_rate: p.source === 'manual' ? p.rate : null,
      })
    } catch {
      outcome = { status: 'unknown' }
    }
    setBusy(null)
    if (rebaseSettles(outcome)) openRequest.current = null
    if (outcome.status === 'ok') {
      setPlan(null)
      setManual('')
      setManualOpen(false)
      setManualRequired(false)
      setAnnounce('')
      setDone(`The group’s currency is now ${p.to}.`)
      router.refresh()
      return
    }
    if (outcome.status === 'unknown') {
      setUnconfirmed(true)
      return
    }
    if (outcome.code === 'REBASE_PREVIEW_STALE') {
      await preview({ note: outcome.message })
      return
    }
    if (outcome.code === 'MANUAL_RATE_NOT_ALLOWED') {
      setManual('')
      setManualOpen(false)
      setManualRequired(false)
      await preview({ manual: null, note: outcome.message })
      return
    }
    setRefusal(outcome)
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void preview()
  }

  const p = plan?.plan
  const reopened = p ? p.balances.filter((b) => b.reopened) : []
  const rateError = refusal?.rateField ? refusal.message : undefined
  const formError = refusal && !refusal.rateField ? refusal.message : undefined
  const canTypeRate =
    manualRequired || manualOpen || (p?.source === 'market' && p.stale)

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
                setManual('')
                setManualOpen(false)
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

          {canTypeRate && manualOpen && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fid('rate')} className="text-sm font-semibold">
                <span aria-hidden="true">
                  1 {currency} = … {target}
                </span>
                <span className="sr-only">
                  Rate: 1 {currencyName(currency, locale)} equals how many{' '}
                  {currencyName(target, locale)}
                </span>
              </label>
              <input
                ref={rateInput}
                id={fid('rate')}
                name="rate"
                inputMode="decimal"
                autoComplete="off"
                value={manual}
                disabled={busy !== null}
                required={manualRequired}
                onChange={(e) => {
                  setManual(e.target.value)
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
                  setManualOpen(true)
                  changed()
                  setFocusRate((n) => n + 1)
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
          <h3 id={fid('preview')} className="font-semibold">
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
          {reopened.length > 0 && (
            <p
              id={fid('reopened')}
              className="rounded-md border border-warning p-3 text-sm"
            >
              Rounding reopens {reopened.length} settled{' '}
              {reopened.length === 1 ? 'balance' : 'balances'}:{' '}
              {reopened.map((b) => name(b.memberId)).join(', ')}. They will owe
              or be owed a small amount after the change. You can still change
              the currency.
            </p>
          )}
          <p id={fid('left')} className="text-sm text-text-secondary">
            {p.rebasesLeft === 0
              ? 'This will be the group’s last currency change.'
              : `You can change the currency ${p.rebasesLeft} more ${p.rebasesLeft === 1 ? 'time' : 'times'} after this.`}
          </p>
          <button
            ref={confirmButton}
            type="button"
            className={primary}
            disabled={busy !== null}
            aria-describedby={[
              reopened.length > 0 ? fid('reopened') : '',
              fid('left'),
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => void confirm()}
          >
            {busy === 'confirm' ? 'Changing…' : `Change to ${p.to}`}
          </button>
        </div>
      )}

      <p role="alert" className="text-sm text-error empty:sr-only">
        {unconfirmed ? UNCONFIRMED : (formError ?? '')}
      </p>
      <p role="status" className="sr-only">
        {announce}
      </p>
      <p role="status" className="text-sm empty:sr-only">
        {done ?? ''}
      </p>
    </section>
  )
}
