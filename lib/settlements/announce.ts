/**
 * What the page announces after a settlement is recorded (spec story 107):
 * "Settlement recorded: you paid Alex $45.00", then what is left between
 * the two, from record_settlement's own result (the nets after the write).
 * A replayed result's nets are historical, so a replay only confirms the
 * payment.
 */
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
  const head = `Settlement recorded: ${who} ${money(result.group_amount_minor)}.`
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
