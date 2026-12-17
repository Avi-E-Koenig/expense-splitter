'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { useEffect, useId, useRef } from 'react'
import {
  firstSettleError,
  paymentCap,
  settleAmountMinor,
  settleCap,
  settleCurrency,
} from '@/lib/settlements/draft'
import { CurrencySelect, RatePreview } from '../fx/rate-fields'
import type { SettleField, SettleMember } from '@/lib/settlements/types'
import type { CurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import { RECORD_BUTTON_ID, useSettle, useSettleIfAny } from './settle-provider'
import { useSheetModal } from '../sheet-modal'

const input =
  'min-h-11 w-full rounded-md border border-border bg-surface px-3 text-text-primary aria-invalid:border-error'

/**
 * The settle form's container, open while the URL says ?add=settlement.
 * The same shell as the add-expense sheet: a dialog, modal while it
 * slides up below lg and a non-modal side column from lg; Esc or Close
 * returns focus to the control that opened it.
 */
export function SettleSheet() {
  const s = useSettle()
  const titleId = useId()
  const ref = useRef<HTMLElement>(null)

  // Opening focuses the amount, or the field a refusal named when the
  // form reopens on one ("Fix it" after it was closed mid-record): this
  // runs after the form's own focus request, so it must not undo it.
  const firstError = firstSettleError(s.errors)
  useEffect(() => {
    if (!s.isOpen) return
    ref.current
      ?.querySelector<HTMLElement>(`[data-field="${firstError ?? 'amount'}"]`)
      ?.focus()
    // Only on opening: later errors are focused by their own request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.isOpen])

  const modal = useSheetModal(ref, s.isOpen)

  if (!s.isOpen) return null
  return (
    <section
      data-sheet="settle"
      ref={ref}
      aria-labelledby={titleId}
      role="dialog"
      aria-modal={modal || undefined}
      tabIndex={-1}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation()
          s.close()
        }
      }}
      className="fixed inset-x-0 bottom-0 z-20 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-surface p-4 shadow-lg lg:sticky lg:inset-x-auto lg:top-4 lg:bottom-auto lg:z-auto lg:max-h-[calc(100dvh-2rem)] lg:rounded-2xl lg:border lg:shadow-none"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-lg font-bold">
          Record a payment
        </h2>
        <button
          type="button"
          onClick={s.close}
          className="min-h-11 min-w-11 rounded-md px-3 font-semibold"
          aria-label="Close the record payment form"
        >
          Close
        </button>
      </div>
      <SettleForm />
    </section>
  )
}

/** "owes $45.00", "is owed $30.00", "settled up": the member's net now. */
function standing(
  m: SettleMember,
  currency: CurrencyCode,
  you: boolean,
  locale: string,
) {
  if (m.net === 0n) return 'settled up'
  const amount = formatMoney(m.net < 0n ? -m.net : m.net, currency, locale)
  if (m.net < 0n) return `${you ? 'owe' : 'owes'} ${amount}`
  return `${you ? 'are owed' : 'is owed'} ${amount}`
}

/**
 * Who paid whom, how much and when. The amount starts at the most this
 * pair can settle (editable for a partial payment), with that limit shown
 * under it. Errors are tied to their control and focus moves to the first
 * one after a failed submit. Frozen while sending.
 */
export function SettleForm() {
  const locale = useNumberLocale()
  const s = useSettle()
  const { ctx, draft, errors } = s
  const uid = useId()
  const fid = (f: SettleField) => `${uid}-${f}`
  const formRef = useRef<HTMLFormElement>(null)
  const submitRef = useRef<HTMLButtonElement>(null)
  const describe = (f: SettleField, ...extra: (string | false)[]) => {
    const ids = [errors[f] && `${fid(f)}-error`, ...extra].filter(Boolean)
    return {
      ...(errors[f] ? { 'aria-invalid': true as const } : {}),
      ...(ids.length ? { 'aria-describedby': ids.join(' ') } : {}),
    }
  }

  const handled = useRef(0)
  useEffect(() => {
    const request = s.focusRequest
    if (!request || request.seq === handled.current) return
    handled.current = request.seq
    formRef.current
      ?.querySelector<HTMLElement>(`[data-field="${request.field}"]`)
      ?.focus()
  }, [s.focusRequest])

  // Anyone with a balance (removed members keep theirs and can settle it),
  // plus whoever the draft already names.
  const choices = ctx.members.filter(
    (m) =>
      !m.removed ||
      m.net !== 0n ||
      m.id === draft.fromId ||
      m.id === draft.toId,
  )
  const option = (m: SettleMember) => {
    const you = m.id === ctx.meId
    const tags = [you && 'you', m.removed && 'removed'].filter(Boolean)
    return `${m.name}${tags.length ? ` (${tags.join(', ')})` : ''}: ${standing(m, ctx.currency, you, locale)}`
  }
  const balance = settleCap(ctx, draft.fromId, draft.toId)
  const cap = paymentCap(ctx, draft.fromId, draft.toId)
  const retry = Boolean(s.unconfirmed)
  // The payment's currency (#12); the cap stays in the group's.
  const currency = settleCurrency(draft, ctx)
  const foreign = currency !== ctx.currency
  const convertedId = `${fid('amount')}-converted`

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        s.submit()
      }}
      className="flex flex-col gap-4"
      aria-busy={s.saving || undefined}
    >
      {(['fromId', 'toId'] as const).map((f) => (
        <div key={f} className="flex flex-col gap-1.5">
          <label htmlFor={fid(f)} className="text-sm font-semibold">
            {f === 'fromId' ? 'From (who paid)' : 'To (who was paid)'}
          </label>
          <select
            id={fid(f)}
            data-field={f}
            className={input}
            value={draft[f]}
            disabled={s.saving}
            onChange={(ev) => s.setField(f, ev.target.value)}
            {...describe(f)}
          >
            <option value="">Choose…</option>
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {option(m)}
              </option>
            ))}
          </select>
          <FieldError id={`${fid(f)}-error`} text={errors[f]} />
        </div>
      ))}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('amount')} className="text-sm font-semibold">
          Amount
        </label>
        <div className="flex items-center gap-2">
          <input
            id={fid('amount')}
            data-field="amount"
            inputMode="decimal"
            autoComplete="off"
            className={`${input} text-lg`}
            value={draft.amount}
            readOnly={s.saving}
            onChange={(ev) => s.setField('amount', ev.target.value)}
            {...describe(
              'amount',
              cap > 0n && `${fid('amount')}-cap`,
              foreign && convertedId,
            )}
          />
          <CurrencySelect
            id={fid('currency')}
            value={currency}
            disabled={s.saving}
            invalid={Boolean(errors.currency)}
            describedBy={
              errors.currency ? `${fid('currency')}-error` : undefined
            }
            onChange={(c) =>
              s.setField('currency', c === ctx.currency ? undefined : c)
            }
          />
        </div>
        {cap > 0n && (
          <p
            id={`${fid('amount')}-cap`}
            className="text-sm text-text-secondary"
          >
            {foreign
              ? balance > cap
                ? // Past one transaction's limit: no single payment settles
                  // it, in any currency.
                  `Up to ${formatMoney(cap, ctx.currency, locale)} in ${ctx.currency} in one payment, once converted: this balance is larger, so it takes several.`
                : `Up to ${formatMoney(cap, ctx.currency, locale)} in ${ctx.currency}, once converted. Paying in ${ctx.currency} can settle it exactly.`
              : balance > cap
                ? `Up to ${formatMoney(cap, ctx.currency, locale)} in one payment: this balance is larger, so it takes several.`
                : `Up to ${formatMoney(cap, ctx.currency, locale)}. Less records a partial payment.`}
          </p>
        )}
        <FieldError id={`${fid('amount')}-error`} text={errors.amount} />
        <FieldError id={`${fid('currency')}-error`} text={errors.currency} />
        <RatePreview
          idBase={uid}
          view={s.rate}
          from={currency}
          to={ctx.currency}
          minorFrom={settleAmountMinor(draft, ctx)}
          locale={locale}
          manualRate={draft.manualRate ?? ''}
          disabled={s.saving}
          error={errors.rate}
          convertedId={convertedId}
          onManualRate={(text) => s.setField('manualRate', text)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('occurredOn')} className="text-sm font-semibold">
          Date
        </label>
        <input
          id={fid('occurredOn')}
          data-field="occurredOn"
          type="date"
          max={ctx.today}
          className={input}
          value={draft.occurredOn}
          readOnly={s.saving}
          onChange={(ev) => s.setField('occurredOn', ev.target.value)}
          {...describe('occurredOn')}
        />
        <FieldError
          id={`${fid('occurredOn')}-error`}
          text={errors.occurredOn}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fid('note')} className="text-sm font-semibold">
          Note (optional)
        </label>
        <textarea
          id={fid('note')}
          data-field="note"
          rows={2}
          className={`${input} py-2`}
          value={draft.note}
          readOnly={s.saving}
          onChange={(ev) => s.setField('note', ev.target.value)}
          {...describe('note')}
        />
        <FieldError id={`${fid('note')}-error`} text={errors.note} />
      </div>
      <FormStatus onKeepEditing={() => submitRef.current?.focus()} />
      <button
        ref={submitRef}
        type="submit"
        aria-disabled={s.saving || undefined}
        className="min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary"
      >
        {s.saving ? 'Recording…' : retry ? 'Try again' : 'Record payment'}
      </button>
    </form>
  )
}

function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? (
    <p id={id} className="text-sm text-error">
      {text}
    </p>
  ) : null
}

/** Whole-form messages: unconfirmed payment, stale balances, confirm-new. */
function FormStatus({ onKeepEditing }: { onKeepEditing: () => void }) {
  const s = useSettle()
  if (s.confirmingNew) return <ConfirmNew onKeepEditing={onKeepEditing} />
  if (!s.formMessage && !s.stale && !(s.unconfirmed && !s.saving)) return null
  return (
    <div className="flex flex-col gap-2 text-sm">
      {s.formMessage && <p className="text-error">{s.formMessage}</p>}
      {s.stale && (
        <button
          type="button"
          className="min-h-11 self-start rounded-md border border-border px-4 font-semibold"
          onClick={s.refreshGroup}
        >
          Refresh the balances (keeps what you typed)
        </button>
      )}
      {s.unconfirmed && !s.saving && (
        <button
          type="button"
          className="min-h-11 self-start rounded-md px-4 font-semibold underline"
          onClick={s.discardUnconfirmed}
        >
          Discard the unconfirmed payment
        </button>
      )}
    </div>
  )
}

function ConfirmNew({ onKeepEditing }: { onKeepEditing: () => void }) {
  const s = useSettle()
  const ref = useRef<HTMLDivElement>(null)
  const textId = useId()
  useEffect(() => ref.current?.focus(), [])
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-label="Unconfirmed payment"
      aria-describedby={textId}
      className="rounded-md border border-warning p-3 text-sm"
    >
      <p id={textId}>
        Your earlier payment may have been recorded. Recording these changes as
        a new payment could record it twice. Check the activity first.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-11 rounded-md border border-border px-4 font-semibold"
          onClick={s.confirmNew}
        >
          Record as a new payment
        </button>
        <button
          type="button"
          className="min-h-11 rounded-md px-4 font-semibold"
          onClick={() => {
            s.cancelNew()
            onKeepEditing()
          }}
        >
          Keep editing
        </button>
      </div>
    </div>
  )
}

/** The balances section's general entry: both members free to choose. */
export function RecordPaymentButton() {
  const s = useSettleIfAny()
  if (!s) return null
  return (
    <button
      id={RECORD_BUTTON_ID}
      type="button"
      aria-expanded={s.isOpen}
      onClick={(ev) => (s.isOpen ? s.close() : s.open(null, ev.currentTarget))}
      className="min-h-11 rounded-md px-3 text-sm font-semibold text-accent underline-offset-4 hover:underline"
    >
      Record a payment
    </button>
  )
}

/**
 * A member row's shortcut: "Pay Alex", "Alex paid you", or (with no
 * member of your own) "Record payment" for the row's natural pair. The
 * form opens with that pair and the most it can settle.
 */
export function SettleRowButton({ memberId }: { memberId: string }) {
  const s = useSettleIfAny()
  const shortcut = s?.shortcuts.get(memberId)
  if (!s || !shortcut) return null
  const name = (id: string) =>
    s.ctx.members.find((m) => m.id === id)?.name ?? 'a member'
  const generic = s.ctx.meId === null
  return (
    <button
      id={`settle-${memberId}`}
      type="button"
      // The generic label repeats per row: name the pair for screen
      // readers and voice control alike.
      aria-label={
        generic
          ? `Record payment: ${name(shortcut.fromId)} to ${name(shortcut.toId)}`
          : undefined
      }
      onClick={(ev) =>
        s.open(
          { fromId: shortcut.fromId, toId: shortcut.toId },
          ev.currentTarget,
        )
      }
      className="min-h-11 rounded-md border border-border px-3 text-sm font-semibold hover:bg-bg-secondary"
    >
      {shortcut.label}
    </button>
  )
}
