/**
 * What the page announces after a settlement is recorded (spec story 107):
 * "Settlement recorded: you paid Alex $45.00", then what is left between
 * the two, from record_settlement's own result (the nets after the write).
 * A replayed result's nets are historical, so a replay only confirms the
 * payment.
 */
import { isCurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'
import type { RecordedSettlement, SettleContext } from './types'

export function settledMessage(
  result: RecordedSettlement,
  ctx: SettleContext,
): string {
  const name = (id: string) =>
    ctx.members.find((m) => m.id === id)?.name ?? 'A member'
  const isMe = (id: string) => id === ctx.meId
  const from = result.from_member
  const to = result.to_member
  const money = (minor: string) =>
    formatMoney(BigInt(minor), ctx.currency, ctx.locale ?? FALLBACK_LOCALE)

  const who = isMe(from)
    ? `you paid ${name(to)}`
    : `${name(from)} paid ${isMe(to) ? 'you' : name(to)}`
  // A payment in another currency (#12): what was paid, and about what it
  // came to (one rounding, so "about": docs/fx.md §6, no exact payoff).
  const paid =
    result.currency !== ctx.currency && isCurrencyCode(result.currency)
      ? `${formatMoney(BigInt(result.amount_minor), result.currency, ctx.locale ?? FALLBACK_LOCALE)} (about ${money(result.group_amount_minor)})`
      : money(result.group_amount_minor)
  const head = `Settlement recorded: ${who} ${paid}.`
  // A replay returns the nets the FIRST call left (docs/ledger-writes.md,
  // "Replay semantics"), not today's: say nothing about balances now.
  if (result.replayed) {
    return `${head} It had already gone through; the balances show where things stand now.`
  }

  const fromSquare = BigInt(result.from_net_minor) === 0n
  const toSquare = BigInt(result.to_net_minor) === 0n
  const subject = (id: string) => (isMe(id) ? 'You' : name(id))
  let tail: string
  if (fromSquare && toSquare) {
    tail = `${subject(from)} and ${isMe(to) ? 'you' : name(to)} are settled up.`
  } else if (fromSquare || toSquare) {
    const square = fromSquare ? from : to
    tail = isMe(square)
      ? "You're settled up."
      : `${name(square)} is settled up.`
  } else {
    const pair = isMe(from)
      ? `you and ${name(to)}`
      : isMe(to)
        ? `you and ${name(from)}`
        : `${name(from)} and ${name(to)}`
    tail = `Up to ${money(result.remaining_minor)} more can be settled between ${pair}.`
  }
  return `${head} ${tail}`
}

/**
 * When the rate moved between the preview and the save (a cache refresh,
 * docs/fx.md §7): what the payment came to, and what the preview said.
 * null when they agree, or with nothing previewed (a retry, the group's
 * own currency).
 */
export function settledRateNote(
  result: RecordedSettlement,
  ctx: SettleContext,
  previewed: bigint | null,
): string | null {
  if (previewed === null) return null
  const confirmed = BigInt(result.group_amount_minor)
  if (confirmed === previewed) return null
  const locale = ctx.locale ?? FALLBACK_LOCALE
  return `Recorded at the current rate: ${formatMoney(confirmed, ctx.currency, locale)} (the preview said ${formatMoney(previewed, ctx.currency, locale)}).`
}
