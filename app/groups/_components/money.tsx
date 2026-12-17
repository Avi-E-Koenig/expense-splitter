import { ArrowDownLeft, ArrowUpRight, Check } from 'lucide-react'
import type { CurrencyCode } from '@/lib/money/currencies'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'
import {
  avatarTextColor,
  initials,
  money,
  position,
  type Tone,
} from '@/lib/dashboard/present'

// Amounts are mono + tabular so columns line up, and may wrap anywhere
// rather than be cut off: a long amount on a narrow screen breaks onto a
// second line instead of being truncated with an ellipsis.
const AMOUNT = 'font-mono tabular-nums [overflow-wrap:anywhere]'

/**
 * An amount. Server-compatible (no hooks): a server component passes the
 * page's resolved locale (#27); a client tree passes useNumberLocale().
 */
export function Money({
  minor,
  currency,
  locale = FALLBACK_LOCALE,
  className = '',
}: {
  minor: bigint
  currency: CurrencyCode
  locale?: string
  className?: string
}) {
  return (
    <span className={`${AMOUNT} ${className}`}>
      {money(minor, currency, locale)}
    </span>
  )
}

export const TONE_TEXT: Record<Tone, string> = {
  owed: 'text-owed',
  owe: 'text-owe',
  settled: 'text-text-secondary',
}

const TONE_ICON = { owed: ArrowDownLeft, owe: ArrowUpRight, settled: Check }

/** The tone's icon. Decorative: the words beside it carry the meaning. */
export function ToneIcon({
  tone,
  className = 'size-4',
}: {
  tone: Tone
  className?: string
}) {
  const Icon = TONE_ICON[tone]
  return <Icon aria-hidden="true" className={className} strokeWidth={2} />
}

/**
 * A net balance as colour + sign. Callers put it next to ToneIcon and
 * words ("You are owed", "owes"), so no cue relies on colour alone
 * (WCAG 1.4.1).
 */
export function SignedAmount({
  net,
  currency,
  locale = FALLBACK_LOCALE,
  className = '',
}: {
  net: bigint
  currency: CurrencyCode
  locale?: string
  className?: string
}) {
  const p = position(net, currency, locale)
  return (
    <span className={`${AMOUNT} ${TONE_TEXT[p.tone]} ${className}`}>
      {/* Hidden from screen readers: the words beside it already say the
          direction, and "owes minus $5" would read as a double negative. */}
      {p.sign && <span aria-hidden="true">{p.sign}</span>}
      {p.amount}
    </span>
  )
}

export function Avatar({
  name,
  color,
  size = 'size-6',
}: {
  name: string
  color: string
  size?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex ${size} shrink-0 items-center justify-center rounded-full text-[0.625rem] font-bold whitespace-nowrap`}
      style={{ backgroundColor: color, color: avatarTextColor(color) }}
    >
      {initials(name)}
    </span>
  )
}
