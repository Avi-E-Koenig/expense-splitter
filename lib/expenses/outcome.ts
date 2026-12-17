/**
 * save_expense's answer → what the form shows. The RPC raises its error
 * code as the message (supabase/migrations/*_save_expense.sql); `details`
 * narrows a few of them.
 *
 * Only a definite refusal is "rejected". Anything else (no response, a
 * gateway or server error, an unrecognised answer) is "unknown": the
 * write may have committed, so the form keeps the request and retries it
 * unchanged, never under a new id.
 */
import { manualRateMessage } from '@/lib/fx/quote'
import { isCurrencyCode } from '@/lib/money/currencies'
import { amountExampleMessage } from '@/lib/money/example'
import { splitRefusal } from './split-contract'
import { percentText } from './split-draft'
import type { DraftField, SaveOutcome } from './types'

export interface RpcError {
  code?: string
  message?: string
  details?: string | null
}

type Rejection = Extract<SaveOutcome, { status: 'rejected' }>

/** The rate refusals' words, shared with the settle form. */
export const FX_RATE_REQUIRED_MESSAGE =
  'There is no market rate for this currency right now. Enter the rate you used.'
export const FX_RATE_NOT_ALLOWED_MESSAGE =
  "The group's own currency takes no rate. Check the currency and try again."
export const CONVERTS_TO_ZERO_MESSAGE =
  "At this rate that's less than the smallest amount in the group's currency. Enter a larger amount."

/** What a refusal we have no message for says (edits word their own). */
export const UNRECOGNISED_REFUSAL =
  "The expense couldn't be saved. Check the form and try again."

const MESSAGES: Record<string, Omit<Rejection, 'status' | 'code'>> = {
  UNSUPPORTED_CURRENCY: {
    field: 'amount',
    message: "This group's currency isn't supported.",
  },
  // #12's rate refusals (docs/fx.md §5). The form checks the same first,
  // so these mean the market changed under it, or a stale page.
  FX_RATE_REQUIRED: {
    field: 'rate',
    message: FX_RATE_REQUIRED_MESSAGE,
  },
  FX_RATE_NOT_ALLOWED: {
    field: 'currency',
    message: FX_RATE_NOT_ALLOWED_MESSAGE,
  },
  AMOUNT_CONVERTS_TO_ZERO: {
    field: 'amount',
    message: CONVERTS_TO_ZERO_MESSAGE,
  },
  DESCRIPTION_INVALID: { field: 'description', message: 'Add a description.' },
  NOTES_INVALID: {
    field: 'notes',
    message: 'Keep notes under 1001 characters.',
  },
  DATE_OUT_OF_RANGE: {
    field: 'occurredOn',
    message: "The date can't be in the future.",
  },
  PAYER_NOT_MEMBER: {
    field: 'payerId',
    message: 'The person who paid is no longer in the group.',
    stale: true,
  },
  CATEGORY_NOT_IN_GROUP: {
    field: 'categoryId',
    message: 'That category no longer exists. Choose another.',
    stale: true,
  },
  NOT_A_MEMBER: {
    message: "You're no longer a member of this group.",
  },
  NOT_AUTHENTICATED: { message: 'Your session ended. Sign in again.' },
  SESSION_CHANGED: {
    message:
      'You signed in as someone else in another tab. Reload to continue as them.',
  },
  EXPENSE_LIMIT: { message: 'This group has reached 1,000 expenses.' },
  NULL_INPUT: {
    message: 'Something was missing. Check the form and try again.',
  },
  IDEMPOTENCY_CONFLICT: {
    message:
      'This save clashed with an earlier one. Check the list before saving again.',
  },
}

/**
 * The split refusals (#10). The client checks the same rules first, so
 * these mean the form and the server disagree: say what the server said.
 */
function split(code: string, details: string | null | undefined): Rejection {
  const bp = details && /^\d+$/.test(details) ? BigInt(details) : null
  const message =
    code === 'PERCENT_NOT_100' && bp !== null
      ? `Percentages must add up to 100%. Currently: ${percentText(bp)}%.`
      : code === 'EXACT_SUM_MISMATCH'
        ? 'The amounts must add up to the total.'
        : code === 'ZERO_TOTAL_WEIGHT'
          ? 'Give at least one person a share.'
          : 'Check how the expense is split.'
  return { status: 'rejected', code, field: 'split', message }
}

/** PARTICIPANTS_INVALID covers several cases: tell them apart. */
function participants(details: string | null | undefined): Rejection {
  if (details === 'not an active member') {
    return {
      status: 'rejected',
      code: 'PARTICIPANTS_INVALID',
      field: 'participantIds',
      message: 'Someone you picked is no longer in the group.',
      stale: true,
    }
  }
  return {
    status: 'rejected',
    code: 'PARTICIPANTS_INVALID',
    field: 'participantIds',
    message:
      details === 'count'
        ? 'Pick at least one person to split with.'
        : 'Check who the expense is split with.',
  }
}

/**
 * INVALID_AMOUNT's words, with an example in the amount's currency (#121).
 * Only a write with an amount can be refused this way; without a valid
 * currency, fall back to the 2-decimal example.
 */
export function invalidAmountMessage(currency: string | undefined): string {
  return amountExampleMessage(isCurrencyCode(currency) ? currency : 'USD')
}

/**
 * The outcome of a failed RPC call. `status` is the HTTP status (0 when
 * there was no response); `currency` the request's amount currency, for
 * INVALID_AMOUNT's example.
 */
export function outcomeOfError(
  error: RpcError | null | undefined,
  status: number,
  currency?: string,
): SaveOutcome {
  // No response, or the server/gateway failed: it may have committed.
  if (status === 0 || status >= 500 || !error) return { status: 'unknown' }
  const code = error.message ?? ''
  if (code === 'MANUAL_RATE_INVALID') {
    // details: lib/money's code for the typed rate (the form's own rule).
    return {
      status: 'rejected',
      code,
      field: 'rate',
      message: manualRateMessage(error.details),
    }
  }
  if (code === 'INVALID_AMOUNT') {
    return {
      status: 'rejected',
      code,
      field: 'amount',
      message: invalidAmountMessage(currency),
    }
  }
  if (code === 'PARTICIPANTS_INVALID') return participants(error.details)
  if (splitRefusal(error)) return split(code, error.details)
  const known = MESSAGES[code]
  if (known) return { status: 'rejected', code, ...known }
  // A refusal we don't recognise (e.g. PostgREST's own 4xx): nothing was
  // written, but say it plainly.
  if (status >= 400 && status < 500) {
    return {
      status: 'rejected',
      code: code || `HTTP_${status}`,
      message: UNRECOGNISED_REFUSAL,
    }
  }
  return { status: 'unknown' }
}

/** The form fields a rejection points at, for focus and messages. */
export function rejectionField(outcome: SaveOutcome): DraftField | undefined {
  return outcome.status === 'rejected' ? outcome.field : undefined
}
