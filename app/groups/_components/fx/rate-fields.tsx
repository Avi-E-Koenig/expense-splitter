'use client'

import { useId, useState } from 'react'
import {
  currencyName,
  formatRate,
  freshnessText,
  rateLabel,
  savedSourceText,
} from '@/lib/fx/display'
import { keptIsDirect, type KeptRate, type RateView } from '@/lib/fx/quote'
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'

const input =
  'min-h-11 w-full rounded-md border border-border bg-surface px-3 text-text-primary aria-invalid:border-error'

/**
 * The currency beside an amount (docs/fx.md §7, story 57). Each option
 * shows its code; its accessible name spells the currency out (story 127).
 */
export function CurrencySelect({
  id,
  value,
  disabled,
  describedBy,
  invalid,
  onChange,
}: {
  id: string
  value: CurrencyCode
  disabled: boolean
  describedBy?: string
  invalid?: boolean
  onChange: (currency: CurrencyCode) => void
}) {
  return (
    <select
      id={id}
      data-field="currency"
      aria-label={`Currency: ${currencyName(value)}`}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      value={value}
      onChange={(ev) => onChange(ev.target.value as CurrencyCode)}
      className="min-h-11 shrink-0 rounded-md border border-border bg-bg-tertiary px-2 text-sm font-semibold text-text-primary aria-invalid:border-error"
    >
      {SUPPORTED_CURRENCIES.map((c) => (
        <option key={c} value={c} aria-label={`${c}, ${currencyName(c)}`}>
          {c}
        </option>
      ))}
    </select>
  )
}

/**
 * An edit's saved rate (#165): kept as saved, with where it came from and
 * whether it was outdated then; after a rebase (#20), converted on to the
 * group's currency of now.
 */
function keptText(kept: KeptRate, to: CurrencyCode, locale: string): string {
  return [
    'Saved rate kept',
    kept.quote === kept.currency ? null : savedSourceText(kept, locale),
    kept.staleAtSave ? 'outdated when saved' : null,
    // Saved at an earlier epoch: composed on read, even when the code
    // matches today's (a round trip, #20).
    keptIsDirect(kept, to)
      ? null
      : `converted to ${to} after a currency change`,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** What the rate line says about where the rate comes from. */
function statusText(
  view: Extract<RateView, { kind: 'foreign' }>,
  to: CurrencyCode,
  locale: string,
): string {
  if (view.manual && !view.manual.error) return 'Manual rate'
  if (view.status === 'kept' && view.kept) {
    return keptText(view.kept, to, locale)
  }
  const q = view.quote
  switch (q.kind) {
    case 'loading':
      return 'Checking the market rate…'
    case 'error':
      return "Couldn't load the market rate. Saving uses the current market rate, or enter one."
    case 'missing':
      return freshnessText('missing', null, new Date(0))
    case 'ready': {
      const status = view.status === 'fresh' ? 'fresh' : 'stale'
      const text = freshnessText(status, q.quote.providerUpdatedAt, q.checkedAt)
      return status === 'stale'
        ? `${text}. You can still save: it will be marked outdated.`
        : text
    }
  }
}

/**
 * Under a foreign amount: what it comes to in the group currency, the
 * rate with its direction and its source or freshness, and the manual
 * rate field ("Edit rate"; open from the start when there is no market
 * rate, docs/fx.md §7).
 *
 * The source line is a live region (always mounted): it changes when the
 * currency does, not on every keystroke. The converted amount is not
 * live; the amount field names it in its description (`convertedId`).
 */
export function RatePreview({
  idBase,
  view,
  from,
  to,
  minorFrom,
  locale,
  manualRate,
  disabled,
  error,
  convertedId,
  onManualRate,
}: {
  idBase: string
  view: RateView
  from: CurrencyCode
  to: CurrencyCode
  /** The amount typed, when valid (minor units of `from`). */
  minorFrom: bigint | null
  locale: string
  manualRate: string
  disabled: boolean
  /** The rate field's error, if any. */
  error?: string
  convertedId: string
  onManualRate: (text: string) => void
}) {
  const uid = useId()
  const [editing, setEditing] = useState(false)
  const foreign = view.kind === 'foreign' ? view : null
  const manualOk = Boolean(foreign?.manual && !foreign.manual.error)
  const stale = Boolean(foreign && !manualOk && foreign.status === 'stale')
  // One live region, mounted in every state (identity included), so the
  // first foreign currency's status is announced: where the rate comes
  // from and how fresh it is. Not the amounts: they change per keystroke.
  const live = (
    <p
      aria-live="polite"
      aria-atomic="true"
      className={`empty:sr-only ${
        stale
          ? 'rounded-md border border-warning p-2'
          : manualOk
            ? 'self-start rounded-sm bg-bg-tertiary px-1.5 py-0.5 font-mono text-xs text-text-secondary'
            : 'text-text-secondary'
      }`}
    >
      {foreign ? statusText(foreign, to, locale) : ''}
    </p>
  )
  if (!foreign) return <div className="flex flex-col gap-2 text-sm">{live}</div>
  const rateId = `${idBase}-rate`
  const panelId = `${uid}-panel`
  const market =
    foreign.quote.kind === 'ready' ? foreign.quote.quote.rate : null
  // An edit's saved rate (#165) is what clearing the field goes back to:
  // never required then, whatever the market has.
  const kept = foreign.kept
  const required = foreign.status === 'missing' && !kept
  // The rate shown: the one a save uses, or a kept one against the group
  // currency it was saved in (#20); none for a former group currency.
  const line =
    foreign.rate !== null
      ? { rate: foreign.rate, to }
      : foreign.status === 'kept' && kept && kept.quote !== from
        ? { rate: kept.rate, to: kept.quote }
        : null
  const open = editing || required || manualRate !== '' || Boolean(error)
  const describedBy = [
    `${rateId}-hint`,
    error && `${rateId}-error`,
    foreign.manual?.farFromMarket && `${rateId}-far`,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div className="flex flex-col gap-2 text-sm">
      {live}
      <p
        id={convertedId}
        className="flex flex-wrap items-baseline gap-x-2 empty:hidden"
      >
        {foreign.converted !== null && minorFrom !== null && (
          <span className="font-mono font-semibold tabular-nums">
            ≈ {formatMoney(foreign.converted, to, locale)}
          </span>
        )}
        {line !== null && <RateText from={from} {...line} locale={locale} />}
      </p>

      {!required && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          disabled={disabled}
          onClick={() => {
            if (open) {
              // Back to the market rate (an edit: to its saved one).
              setEditing(false)
              onManualRate('')
            } else setEditing(true)
          }}
          className="min-h-11 self-start rounded-md px-2 font-semibold text-accent underline-offset-4 hover:underline"
        >
          {open
            ? kept
              ? 'Keep the saved rate'
              : 'Use the market rate'
            : 'Edit rate'}
        </button>
      )}

      <div id={panelId} hidden={!open} className="flex flex-col gap-1.5">
        <label htmlFor={rateId} className="font-semibold">
          Exchange rate{required ? '' : ' (optional)'}
        </label>
        <p id={`${rateId}-hint`} className="text-text-secondary">
          {required
            ? `No market rate available. Enter what 1 ${from} (${currencyName(from)}) was worth in ${to} (${currencyName(to)}).`
            : `What 1 ${from} (${currencyName(from)}) was worth in ${to} (${currencyName(to)}).`}
        </p>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="shrink-0 font-mono">
            1 {from} =
          </span>
          <input
            id={rateId}
            data-field="rate"
            inputMode="decimal"
            autoComplete="off"
            className={`${input} font-mono`}
            value={manualRate}
            readOnly={disabled}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(ev) => onManualRate(ev.target.value)}
          />
          <span aria-hidden="true" className="shrink-0 font-mono">
            {to}
          </span>
        </div>
        {error && (
          <p id={`${rateId}-error`} className="text-error">
            {error}
          </p>
        )}
        {foreign.manual?.farFromMarket && market !== null && (
          <p
            id={`${rateId}-far`}
            className="rounded-md border border-warning p-2"
          >
            This rate is far from the market rate (
            {formatRate(from, to, market, locale)}). Check it before saving; you
            can still save it.
          </p>
        )}
      </div>
    </div>
  )
}

/** "1 EUR = 1.25 USD", spelled out for screen readers. */
function RateText({
  from,
  to,
  rate,
  locale,
}: {
  from: CurrencyCode
  to: CurrencyCode
  rate: string
  locale: string
}) {
  let shown: string
  let spoken: string
  try {
    shown = formatRate(from, to, rate, locale)
    spoken = rateLabel(from, to, rate, locale)
  } catch {
    // A saved rate outside the stored domain (a malformed read): as stored.
    shown = spoken = `1 ${from} = ${rate} ${to}`
  }
  return (
    <span className="font-mono text-text-secondary">
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{spoken}</span>
    </span>
  )
}
