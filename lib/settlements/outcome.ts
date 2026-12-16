/**
 * record_settlement's answer → what the settle form shows, and whether it
 * settles an unconfirmed request. The RPC raises its error code as the
 * message (supabase/migrations/*_record_settlement.sql); `details` narrows
 * a few of them.
 *
 * Only a definite refusal is "rejected". Anything else (no response, a
 * gateway or server error) is "unknown": it may have committed, so the
 * form keeps the request and retries it unchanged.
 */
import type { RpcError } from '@/lib/expenses/outcome'
import { settles } from '@/lib/ledger/requests'
import { isCurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'
import type { SettleOutcome } from './types'

type Rejection = Extract<SettleOutcome, { status: 'rejected' }>

const CHANGED = 'Balances changed since this page loaded. Refresh to see them.'

const MESSAGES: Record<string, Omit<Rejection, 'status' | 'code'>> = {
  INVALID_AMOUNT: { field: 'amount', message: 'Enter an amount like 12.50.' },
  UNSUPPORTED_CURRENCY: {
    field: 'amount',
    message: "This group's currency isn't supported.",
  },
  FX_RATE_REQUIRED: {
    field: 'amount',
    message: "For now, settlements are in the group's currency only.",
  },
  NOTE_INVALID: {
    field: 'note',
    message: 'Keep the note under 501 characters.',
  },
  DATE_OUT_OF_RANGE: {
    field: 'occurredOn',
    message: "The date can't be in the future.",
  },
  SAME_MEMBER: {
    field: 'toId',
    message: 'Choose someone other than the payer.',
  },
  PAYER_NOT_OWING: {
    field: 'fromId',
    message: `The payer no longer owes anything. ${CHANGED}`,
    stale: true,
  },
  RECIPIENT_NOT_OWED: {
    field: 'toId',
    message: `They're no longer owed anything. ${CHANGED}`,
    stale: true,
  },
  NOT_A_MEMBER: { message: "You're no longer a member of this group." },
  NOT_AUTHENTICATED: { message: 'Your session ended. Sign in again.' },
  SESSION_CHANGED: {
    message:
      'You signed in as someone else in another tab. Reload to continue as them.',
  },
  NULL_INPUT: {
    message: 'Something was missing. Check the form and try again.',
  },
  IDEMPOTENCY_CONFLICT: {
    message:
      'This payment clashed with an earlier one. Check the list before recording it again.',
  },
}

/**
 * `status` is the HTTP status (0 when there was no response); `currency`
 * the request's, to state the new cap as money.
 */
export function settleOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
  currency: string,
  locale: string = FALLBACK_LOCALE,
): SettleOutcome {
  if (status === 0 || status >= 500 || !error) return { status: 'unknown' }
  const code = error.message ?? ''
  if (code === 'AMOUNT_EXCEEDS_BALANCE') {
    // details: the cap now, in minor units, as a decimal string.
    const cap =
      error.details &&
      /^\d{1,19}$/.test(error.details) &&
      isCurrencyCode(currency)
        ? formatMoney(BigInt(error.details), currency, locale)
        : null
    return {
      status: 'rejected',
      code,
      field: 'amount',
      stale: true,
      message: cap
        ? `Balances changed: at most ${cap} can be settled now. Refresh to see them.`
        : `Balances changed: that's more than can be settled now. Refresh to see them.`,
    }
  }
  if (code === 'SETTLEMENT_MEMBER_INVALID') {
    return {
      status: 'rejected',
      code,
      field: error.details === 'from' ? 'fromId' : 'toId',
      stale: true,
      message: `That member isn't in this group any more. ${CHANGED}`,
    }
  }
  const known = MESSAGES[code]
  if (known) return { status: 'rejected', code, ...known }
  if (status >= 400 && status < 500) {
    return {
      status: 'rejected',
      code: code || `HTTP_${status}`,
      message:
        "The payment couldn't be recorded. Check the form and try again.",
    }
  }
  return { status: 'unknown' }
}

/**
 * record_settlement's refusals that come after its replay lookup (step 5):
 * had the first send committed, a retry would have been replayed first.
 */
const AFTER_REPLAY = new Set([
  'FX_RATE_REQUIRED',
  'SETTLEMENT_MEMBER_INVALID',
  'PAYER_NOT_OWING',
  'RECIPIENT_NOT_OWED',
  'AMOUNT_EXCEEDS_BALANCE',
])

export function settleSettles(outcome: SettleOutcome, retry: boolean): boolean {
  return settles(outcome, retry, (refusal) => AFTER_REPLAY.has(refusal.code))
}
