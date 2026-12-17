/**
 * The settle form's draft: the net cap, the prefill, the row shortcuts,
 * client-side checks and the RPC request.
 *
 * The client checks only to give fast, specific messages; record_settlement
 * re-checks everything after taking the group lock (it is the authority).
 * Money stays in bigint minor units throughout: never a float.
 */
import {
  amountToString,
  MAX_ABS_AMOUNT_MINOR,
  parseAmount,
} from '@/lib/money/decimal'
import { validateManualRate } from '@/lib/fx/manual'
import { noPaymentFits, rateError, type RateView } from '@/lib/fx/quote'
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'
import { MoneyInputError } from '@/lib/money/errors'
import { amountExampleMessage } from '@/lib/money/example'
import { formatMoney } from '@/lib/money/format'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'
import { noPaymentFitsMessage } from './outcome'
import type {
  RecordSettlementArgs,
  SettleContext,
  SettleDraft,
  SettleField,
  SettleMember,
} from './types'

export const NOTE_MAX = 500

const find = (ctx: SettleContext, id: string) =>
  ctx.members.find((m) => m.id === id)

/**
 * The net-position cap: the most `from` can pay `to`, min(what `from`
 * owes, what `to` is owed). 0n when the pair can't settle at all.
 */
export function settleCap(
  ctx: SettleContext,
  fromId: string,
  toId: string,
): bigint {
  const from = find(ctx, fromId)
  const to = find(ctx, toId)
  if (!from || !to || from.id === to.id) return 0n
  if (from.net >= 0n || to.net <= 0n) return 0n
  const owes = -from.net
  return owes < to.net ? owes : to.net
}

/**
 * The most ONE payment from `from` to `to` can be: the net cap, but never
 * more than a single transaction may hold (record_settlement's 15 digits).
 * Balances aggregate many expenses and can be larger: those take several
 * payments.
 */
export function paymentCap(
  ctx: SettleContext,
  fromId: string,
  toId: string,
): bigint {
  const cap = settleCap(ctx, fromId, toId)
  return cap > MAX_ABS_AMOUNT_MINOR ? MAX_ABS_AMOUNT_MINOR : cap
}

/**
 * A suggested amount from the URL (#26's settleAmount: minor units, as a
 * suggestion card wrote it). It is user input like any URL: used only if
 * it is a plain positive integer that fits the pair's live one-payment
 * cap; otherwise null, silently, and the prefill is the cap. So a stale
 * link (the balances moved on) can never prefill more than may be paid.
 */
export function suggestedAmount(
  ctx: SettleContext,
  fromId: string,
  toId: string,
  raw: string | null,
): bigint | null {
  if (raw === null || !/^[1-9]\d{0,17}$/.test(raw)) return null
  const amount = BigInt(raw)
  return amount <= paymentCap(ctx, fromId, toId) ? amount : null
}

/**
 * A draft for one pair, its amount prefilled with what one payment can be,
 * or with a (validated) suggested amount.
 */
export function defaultSettleDraft(
  ctx: SettleContext,
  fromId: string,
  toId: string,
  suggested: bigint | null = null,
): SettleDraft {
  const cap = suggested ?? paymentCap(ctx, fromId, toId)
  return {
    fromId,
    toId,
    amount: cap > 0n ? amountToString(cap, ctx.currency) : '',
    occurredOn: ctx.today,
    note: '',
  }
}

export interface Shortcut {
  fromId: string
  toId: string
  /** The button's text: "Pay Alex", "Alex paid you", "Record payment". */
  label: string
}

/**
 * Member balances' per-row shortcuts, by the row's member id. With a
 * member of your own: rows that can settle with you ("Pay Alex" when you
 * owe and Alex is owed; "Alex paid you" the other way round). Without one
 * (you aren't linked to a member): each row paired with the largest
 * balance on the other side, debtor to creditor, with no "you" wording.
 */
export function settleShortcuts(ctx: SettleContext): Map<string, Shortcut> {
  const shortcuts = new Map<string, Shortcut>()
  const me = ctx.meId ? find(ctx, ctx.meId) : undefined
  if (me) {
    for (const m of ctx.members) {
      if (m.id === me.id) continue
      if (settleCap(ctx, me.id, m.id) > 0n) {
        shortcuts.set(m.id, {
          fromId: me.id,
          toId: m.id,
          label: `Pay ${m.name}`,
        })
      } else if (settleCap(ctx, m.id, me.id) > 0n) {
        shortcuts.set(m.id, {
          fromId: m.id,
          toId: me.id,
          label: `${m.name} paid you`,
        })
      }
    }
    return shortcuts
  }
  if (ctx.meId) return shortcuts // your member isn't in this snapshot
  const largest = (owed: boolean) =>
    ctx.members
      .filter((m) => (owed ? m.net > 0n : m.net < 0n))
      .reduce<SettleMember | undefined>((best, m) => {
        if (!best) return m
        const a = owed ? m.net : -m.net
        const b = owed ? best.net : -best.net
        return a > b ? m : best
      }, undefined)
  const creditor = largest(true)
  const debtor = largest(false)
  for (const m of ctx.members) {
    if (m.net > 0n && debtor) {
      shortcuts.set(m.id, {
        fromId: debtor.id,
        toId: m.id,
        label: 'Record payment',
      })
    } else if (m.net < 0n && creditor) {
      shortcuts.set(m.id, {
        fromId: m.id,
        toId: creditor.id,
        label: 'Record payment',
      })
    }
  }
  return shortcuts
}

/** The payment's currency (#12): its own, else the group's. */
export function settleCurrency(
  draft: Pick<SettleDraft, 'currency'>,
  ctx: Pick<SettleContext, 'currency'>,
): CurrencyCode {
  return draft.currency ?? ctx.currency
}

/** Amount text → minor units, or null while it isn't a valid amount. */
export function settleAmountMinor(
  draft: SettleDraft,
  ctx: SettleContext,
): bigint | null {
  try {
    const minor = parseAmount(draft.amount.trim(), settleCurrency(draft, ctx))
    return minor > 0n ? minor : null
  } catch (error) {
    if (error instanceof MoneyInputError) return null
    throw error
  }
}

function amountMessage(text: string, currency: CurrencyCode): string | null {
  if (text === '') return 'Enter an amount.'
  try {
    const minor = parseAmount(text, currency)
    return minor > 0n ? null : 'The amount must be more than zero.'
  } catch (error) {
    if (!(error instanceof MoneyInputError)) throw error
    switch (error.code) {
      case 'TOO_MANY_DECIMALS':
        return currency === 'JPY' || currency === 'KRW'
          ? `${currency} has no decimals.`
          : 'Too many decimal places.'
      case 'AMOUNT_OUT_OF_RANGE':
        return 'That amount is too large.'
      case 'NEGATIVE_NOT_ALLOWED':
        return 'The amount must be more than zero.'
      default:
        return amountExampleMessage(currency)
    }
  }
}

/** "You" for your own member, otherwise the name. */
function subject(ctx: SettleContext, m: SettleMember): string {
  return m.id === ctx.meId ? 'You' : m.name
}

/** "you owe" / "Jo owes"; "you're owed" / "Alex is owed". */
function capReason(ctx: SettleContext, from: SettleMember, to: SettleMember) {
  if (-from.net <= to.net) {
    return from.id === ctx.meId ? 'what you owe' : `what ${from.name} owes`
  }
  return to.id === ctx.meId ? "what you're owed" : `what ${to.name} is owed`
}

export type SettleErrors = Partial<Record<SettleField, string>>

/**
 * Every problem the client can see, by field; empty when it can send. The
 * net-position rule is spelled out: who isn't owed, who owes nothing, and
 * the most this pair can settle.
 */
export function validateSettleDraft(
  draft: SettleDraft,
  ctx: SettleContext,
  /** The rate view for a foreign currency (#12), if the form has one. */
  rate?: RateView,
): SettleErrors {
  const errors: SettleErrors = {}
  const from = find(ctx, draft.fromId)
  const to = find(ctx, draft.toId)

  if (!from) errors.fromId = 'Choose who paid.'
  else if (from.net >= 0n) {
    errors.fromId =
      from.id === ctx.meId
        ? "You don't owe anything."
        : `${from.name} doesn't owe anything.`
  }
  if (!to) errors.toId = 'Choose who was paid.'
  else if (from && to.id === from.id) {
    errors.toId = 'Choose someone other than the payer.'
  } else if (to.net <= 0n) {
    errors.toId =
      to.id === ctx.meId
        ? "You aren't owed anything."
        : `${subject(ctx, to)} isn't owed anything.`
  }

  const locale = ctx.locale ?? FALLBACK_LOCALE
  const pairOk = Boolean(from && to && !errors.fromId && !errors.toId)
  const cap = pairOk ? settleCap(ctx, draft.fromId, draft.toId) : 0n
  const tooLargeForOne = `At most ${formatMoney(MAX_ABS_AMOUNT_MINOR, ctx.currency, locale)} in one payment: record a larger balance as several payments.`
  const currency = settleCurrency(draft, ctx)
  const foreign = currency !== ctx.currency
  const amount = amountMessage(draft.amount.trim(), currency)
  const rateProblem =
    foreign && rate && isCurrencyCode(draft.currency) ? rateError(rate) : null
  if (foreign && !isCurrencyCode(draft.currency)) {
    errors.currency = 'Choose a currency.'
  }
  if (rateProblem) errors.rate = rateProblem
  if (amount) {
    // Past one transaction's limit on a balance that is larger still:
    // say how to settle it, not just "too large".
    errors.amount =
      amount === 'That amount is too large.' && cap > MAX_ABS_AMOUNT_MINOR
        ? tooLargeForOne
        : amount
  } else if (foreign) {
    // The cap is in the group's currency: a foreign payment must fit once
    // converted (docs/fx.md §6). Unknown until the rate is; the server
    // checks it either way.
    const converted =
      rate?.kind === 'foreign' && !rateProblem ? rate.converted : null
    const one = cap > MAX_ABS_AMOUNT_MINOR ? MAX_ABS_AMOUNT_MINOR : cap
    if (converted === 0n) {
      errors.amount = `At this rate that's less than the smallest amount in ${ctx.currency}. Enter a larger amount.`
    } else if (
      from &&
      to &&
      pairOk &&
      rate?.kind === 'foreign' &&
      rate.rate !== null &&
      converted !== null &&
      converted > one &&
      noPaymentFits(one, rate.rate, currency, ctx.currency)
    ) {
      // Not an amount problem: no amount in this currency fits (§6, the
      // RPC's NO_PAYMENT_FITS). Point at the currency picker instead.
      errors.currency = noPaymentFitsMessage(currency)
    } else if (from && to && pairOk && converted !== null && converted > one) {
      errors.amount = `That's about ${formatMoney(converted, ctx.currency, locale)} at this rate: at most ${formatMoney(one, ctx.currency, locale)} can be settled.`
    }
  } else if (from && to && pairOk) {
    const minor = settleAmountMinor(draft, ctx)
    if (minor !== null && minor > cap) {
      errors.amount = `At most ${formatMoney(cap, ctx.currency, locale)}: ${capReason(ctx, from, to)}.`
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.occurredOn)) {
    errors.occurredOn = 'Choose a date.'
  } else if (draft.occurredOn < '0001-01-01' || draft.occurredOn > ctx.today) {
    errors.occurredOn = "The date can't be in the future."
  }
  if (draft.note.trim().length > NOTE_MAX) {
    errors.note = `Keep the note under ${NOTE_MAX + 1} characters.`
  }
  return errors
}

/** The fields in the order the form shows them: first error gets focus. */
export const SETTLE_FIELD_ORDER: SettleField[] = [
  'fromId',
  'toId',
  'amount',
  'currency',
  'rate',
  'occurredOn',
  'note',
]

export function firstSettleError(errors: SettleErrors): SettleField | null {
  return SETTLE_FIELD_ORDER.find((f) => errors[f]) ?? null
}

/** The RPC request for a valid draft. */
export function toSettleRequest(
  draft: SettleDraft,
  ctx: SettleContext,
  requestId: string,
): RecordSettlementArgs {
  const minor = settleAmountMinor(draft, ctx)
  if (minor === null) {
    throw new Error('toSettleRequest: the draft has no valid amount')
  }
  const note = draft.note.trim()
  const currency = settleCurrency(draft, ctx)
  // A typed rate (#12), validated as typed (no trimming: " 0.5 " is
  // refused, §3), then canonical ("0.50" → "0.5"), for a foreign currency
  // only (the RPC refuses one for the group's).
  const manual = draft.manualRate ?? ''
  return {
    p_group_id: ctx.groupId,
    p_request_id: requestId,
    p_from_member: draft.fromId,
    p_to_member: draft.toId,
    p_amount_minor: minor.toString(),
    p_currency: currency,
    p_occurred_on: draft.occurredOn,
    p_note: note === '' ? null : note,
    ...(currency !== ctx.currency &&
      manual !== '' && { p_manual_rate: validateManualRate(manual).text }),
  }
}

/**
 * The payload without its request id, as one string: two requests with the
 * same fingerprint are the same settlement. Tells "retry" from "changed".
 */
export function settleFingerprint(args: RecordSettlementArgs): string {
  return JSON.stringify({ ...args, p_request_id: null })
}

/** The draft a stored request came from (to restore an unconfirmed one). */
export function settleDraftFromRequest(
  args: RecordSettlementArgs,
  ctx: SettleContext,
): SettleDraft {
  const currency = isCurrencyCode(args.p_currency)
    ? args.p_currency
    : ctx.currency
  return {
    fromId: args.p_from_member,
    toId: args.p_to_member,
    amount: amountToString(BigInt(args.p_amount_minor), currency),
    occurredOn: args.p_occurred_on,
    note: args.p_note ?? '',
    ...(currency !== ctx.currency && {
      currency,
      manualRate: args.p_manual_rate ?? '',
    }),
  }
}
