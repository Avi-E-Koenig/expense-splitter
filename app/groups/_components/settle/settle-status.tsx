'use client'

import { useNumberLocale } from '@/lib/money/number-locale'
import { isCurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import { useSettleIfAny } from './settle-provider'

/**
 * Payments the server's data doesn't show yet, at the top of the activity
 * list: "Recording…" while sent, "Not confirmed" without an answer. A
 * recorded one stays until the refreshed list has its settlement id.
 */
export function PendingSettlements() {
  const locale = useNumberLocale()
  const s = useSettleIfAny()
  if (!s || s.pending.length === 0) return null
  const name = (id: string) =>
    s.ctx.members.find((m) => m.id === id)?.name ?? 'A member'
  return (
    <ul aria-label="Payments being recorded" className="flex flex-col gap-2">
      {s.pending.map((p) => (
        <li
          key={p.requestId}
          className="flex items-center justify-between gap-3 rounded-md border border-dashed border-owed p-3"
        >
          <span>
            <span className="font-semibold">
              {name(p.args.p_from_member)} paid {name(p.args.p_to_member)}
            </span>{' '}
            <span className="text-sm text-text-secondary">
              {p.state === 'unknown' ? 'Not confirmed' : 'Recording…'}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <span className="tabular-nums">
              {formatMoney(
                BigInt(p.args.p_amount_minor),
                // In the payment's own currency (#12).
                isCurrencyCode(p.args.p_currency)
                  ? p.args.p_currency
                  : s.ctx.currency,
                locale,
              )}
            </span>
            {p.state === 'unknown' && !s.isOpen && (
              <button
                type="button"
                className="min-h-11 rounded-md px-3 font-semibold underline"
                onClick={(ev) => s.open(null, ev.currentTarget)}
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
 * The last payment's outcome, outside the sheet so it survives it closing:
 * "Settlement recorded: you paid Alex $45.00…", or why it wasn't.
 */
export function SettleNotice() {
  const s = useSettleIfAny()
  if (!s?.notice) return null
  const { notice } = s
  if (notice.kind === 'unknown' && s.isOpen) return null // the form says it
  return (
    <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-bg-secondary p-3 text-sm">
      <div>
        {notice.kind === 'saved' && <p>{notice.text}</p>}
        {notice.kind === 'saved' && notice.rateNote && (
          <p className="mt-1">{notice.rateNote}</p>
        )}
        {notice.kind === 'unknown' && (
          <p>
            A payment wasn&apos;t confirmed.{' '}
            <button
              type="button"
              className="inline-flex min-h-11 min-w-11 items-center justify-center font-semibold underline"
              onClick={(ev) => s.open(null, ev.currentTarget)}
            >
              Review it
            </button>
          </p>
        )}
        {notice.kind === 'rejected' && !s.isOpen && (
          <p>
            Not recorded: {notice.text}{' '}
            <button
              type="button"
              className="inline-flex min-h-11 min-w-11 items-center justify-center font-semibold underline"
              onClick={(ev) => s.open(null, ev.currentTarget)}
            >
              Fix it
            </button>
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={s.dismissNotice}
        className="min-h-11 min-w-11 rounded-md px-2"
        aria-label="Dismiss"
      >
        ×
      </button>
    </div>
  )
}
