'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { isCurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import { useEntry } from './entry-provider'

/**
 * Saves the server's data doesn't show yet, at the top of the activity
 * list: "Saving…" while sent, "Not confirmed" without an answer. A saved
 * row stays until the refreshed list includes its expense id, then this
 * drops it (reconciled by id).
 */
export function PendingExpenses() {
  const locale = useNumberLocale()
  const { pending, ctx, isOpen, open } = useEntry()
  if (pending.length === 0) return null
  return (
    <ul aria-label="Expenses being saved" className="flex flex-col gap-2">
      {pending.map((p) => (
        <li
          key={p.requestId}
          className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border p-3"
        >
          <span>
            <span className="font-semibold">{p.args.p_description}</span>{' '}
            <span className="text-sm text-text-secondary">
              {p.state === 'unknown' ? 'Not confirmed' : 'Saving…'}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <span className="tabular-nums">
              {formatMoney(
                BigInt(p.args.p_amount_minor),
                isCurrencyCode(p.args.p_currency)
                  ? p.args.p_currency
                  : ctx.currency,
                locale,
              )}
            </span>
            {p.state === 'unknown' && !isOpen && (
              <button
                type="button"
                className="min-h-11 rounded-md px-3 font-semibold underline"
                onClick={(ev) => open(ev.currentTarget)}
              >
                Review
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The outcome of the last save, outside the sheet so it survives the sheet
 * closing: the confirmation, any difference between the preview and the
 * saved shares, or why it wasn't saved.
 */
export function SaveNotice() {
  const { notice, dismissNotice, isOpen, open } = useEntry()
  if (!notice) return null
  if (notice.kind === 'unknown' && isOpen) return null // the form says it
  return (
    <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-bg-secondary p-3 text-sm">
      <div>
        {notice.kind === 'saved' && (
          <>
            <p>{notice.text}</p>
            {notice.rateNote && <p className="mt-1">{notice.rateNote}</p>}
            {notice.differences.length > 0 && (
              <>
                <p className="mt-1">
                  The saved shares differ from the preview:
                </p>
                <ul className="list-disc pl-5">
                  {notice.differences.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {notice.kind === 'unknown' && (
          <p>
            A save wasn&apos;t confirmed.{' '}
            <button
              type="button"
              className="inline-flex min-h-11 min-w-11 items-center justify-center font-semibold underline"
              onClick={(ev) => open(ev.currentTarget)}
            >
              Review it
            </button>
          </p>
        )}
        {notice.kind === 'rejected' && !isOpen && (
          <p>
            Not saved: {notice.text}{' '}
            <button
              type="button"
              className="inline-flex min-h-11 min-w-11 items-center justify-center font-semibold underline"
              onClick={(ev) => open(ev.currentTarget)}
            >
              Fix it
            </button>
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={dismissNotice}
        className="min-h-11 min-w-11 rounded-md px-2"
        aria-label="Dismiss"
      >
        ×
      </button>
    </div>
  )
}
