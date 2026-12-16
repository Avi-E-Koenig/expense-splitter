'use client'

import type { CurrencyCode } from '@/lib/money/currencies'
import { money, position, TONE_TEXT } from '@/lib/dashboard/present'
import { useNumberLocale } from '@/lib/money/number-locale'

// Amounts are mono + tabular so columns line up, and may wrap anywhere
// rather than be cut off: a long amount on a narrow screen breaks onto a
// second line instead of being truncated with an ellipsis.
const AMOUNT = 'font-mono tabular-nums [overflow-wrap:anywhere]'

export function Money({
  minor,
  currency,
  className = '',
}: {
  minor: bigint
  currency: CurrencyCode
  className?: string
}) {
  return (
    <span className={`${AMOUNT} ${className}`}>
      {money(minor, currency, useNumberLocale())}
    </span>
  )
}

/**
 * A net balance as colour + sign. Callers put it next to ToneIcon and
 * words ("You are owed", "owes"), so no cue relies on colour alone
 * (WCAG 1.4.1).
 */
export function SignedAmount({
  net,
  currency,
  className = '',
}: {
  net: bigint
  currency: CurrencyCode
  className?: string
}) {
  const p = position(net, currency, useNumberLocale())
  return (
    <span className={`${AMOUNT} ${TONE_TEXT[p.tone]} ${className}`}>
      {/* Hidden from screen readers: the words beside it already say the
          direction, and "owes minus $5" would read as a double negative. */}
      {p.sign && <span aria-hidden="true">{p.sign}</span>}
      {p.amount}
    </span>
  )
}
