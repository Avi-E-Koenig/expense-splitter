/**
 * Currency rebase (#20, docs/fx.md §9): the preview and confirm answers
 * parsed from the network, and their refusals → what the owner reads.
 *
 * preview_currency_rebase and rebase_group_currency answer the same plan:
 * the rate, every member's net before and after (group minor units, the
 * old and the new currency), and which settled balances rounding reopens.
 * Amounts arrive as decimal strings; they are checked here, not trusted.
 */

import { unansweredStatus } from '@/lib/auth/unanswered'
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'
import type { RpcError } from './manage'

/** At most this many currency changes per group (Avi, 2026-12-16). */
export const REBASE_CAP = 10

export interface RebaseBalance {
  memberId: string
  /** In the current currency's minor units. */
  oldNet: bigint
  /** In the new currency's minor units. */
  newNet: bigint
  /** Settled before (0), not after: rounding reopened it. */
  reopened: boolean
}

export interface RebasePlan {
  ledgerRevision: string
  /** The epoch this rebase opens (1 = the first change). */
  epoch: number
  /** Changes left after this one. */
  rebasesLeft: number
  from: CurrencyCode
  to: CurrencyCode
  /** Exact decimal text: 1 from = rate to. */
  rate: string
  source: 'market' | 'manual'
  /** The market snapshot the rate came from; null for a manual rate. */
  snapshotId: string | null
  providerUpdatedAt: string | null
  /** The market pair was stale when previewed (always false for manual). */
  stale: boolean
  balances: RebaseBalance[]
}

/** One entry of the audit list (snapshot `rebases`), newest first. */
export interface RebaseEntry {
  epoch: number
  from: CurrencyCode
  to: CurrencyCode
  rate: string
  source: 'market' | 'manual'
  providerUpdatedAt: string | null
  stale: boolean
  /** The account that confirmed it; null once that account is deleted. */
  createdBy: string | null
  createdAt: string
  balances: RebaseBalance[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const INTEGER = /^-?(0|[1-9][0-9]{0,18})$/
const RATE = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,12})?$/
const REVISION = /^(0|[1-9][0-9]{0,18})$/

class ShapeError extends Error {}

function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ShapeError()
  return v as Record<string, unknown>
}
function str(r: Record<string, unknown>, k: string, re?: RegExp): string {
  const v = r[k]
  if (typeof v !== 'string' || (re && !re.test(v))) throw new ShapeError()
  return v
}
function optStr(r: Record<string, unknown>, k: string): string | null {
  const v = r[k]
  if (v === null || v === undefined) return null
  if (typeof v !== 'string') throw new ShapeError()
  return v
}
function int(r: Record<string, unknown>, k: string, min: number, max: number) {
  const v = r[k]
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    throw new ShapeError()
  return v
}
function bool(r: Record<string, unknown>, k: string): boolean {
  const v = r[k]
  if (typeof v !== 'boolean') throw new ShapeError()
  return v
}
function ccy(r: Record<string, unknown>, k: string): CurrencyCode {
  const v = str(r, k)
  if (!isCurrencyCode(v)) throw new ShapeError()
  return v
}
function source(r: Record<string, unknown>, k: string): 'market' | 'manual' {
  const v = str(r, k)
  if (v !== 'market' && v !== 'manual') throw new ShapeError()
  return v
}

function balances(v: unknown): RebaseBalance[] {
  if (!Array.isArray(v)) throw new ShapeError()
  return v.map((x) => {
    const b = obj(x)
    return {
      memberId: str(b, 'member_id', UUID),
      oldNet: BigInt(str(b, 'old_net_minor', INTEGER)),
      newNet: BigInt(str(b, 'new_net_minor', INTEGER)),
      reopened: bool(b, 'reopened'),
    }
  })
}

/** A preview or confirm answer, or null when it isn't one. */
export function parseRebasePlan(value: unknown): RebasePlan | null {
  try {
    const r = obj(value)
    const plan: RebasePlan = {
      ledgerRevision: str(r, 'ledger_revision', REVISION),
      epoch: int(r, 'epoch', 1, REBASE_CAP),
      rebasesLeft: int(r, 'rebases_left', 0, REBASE_CAP - 1),
      from: ccy(r, 'from_currency'),
      to: ccy(r, 'to_currency'),
      rate: str(r, 'rate', RATE),
      source: source(r, 'rate_source'),
      snapshotId: optStr(r, 'snapshot_id'),
      providerUpdatedAt: optStr(r, 'provider_updated_at'),
      stale: bool(r, 'stale'),
      balances: balances(r.balances),
    }
    if (plan.from === plan.to) return null
    if ((plan.source === 'market') !== (plan.snapshotId !== null)) return null
    if (plan.snapshotId !== null && !REVISION.test(plan.snapshotId)) return null
    return plan
  } catch {
    return null
  }
}

/** The snapshot's `rebases` list; absent (an older database) = none. */
export function parseRebaseEntries(value: unknown): RebaseEntry[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('rebases: not a list')
  return value.map((x) => {
    try {
      const r = obj(x)
      const createdBy = optStr(r, 'created_by')
      if (createdBy !== null && !UUID.test(createdBy)) throw new ShapeError()
      return {
        epoch: int(r, 'epoch', 1, REBASE_CAP),
        from: ccy(r, 'from_currency'),
        to: ccy(r, 'to_currency'),
        rate: str(r, 'rate', RATE),
        source: source(r, 'rate_source'),
        providerUpdatedAt: optStr(r, 'provider_updated_at'),
        stale: bool(r, 'stale_at_rebase'),
        createdBy,
        createdAt: str(r, 'created_at'),
        balances: balances(r.balances),
      }
    } catch {
      throw new Error('rebases: a malformed entry')
    }
  })
}

export type RebaseRejection = {
  status: 'rejected'
  code: string
  message: string
  /** REBASE_PREVIEW_STALE: what moved ('revision' or 'rate'). */
  stale?: 'revision' | 'rate'
  /** The refusal is about the typed rate (focus and describe it). */
  rateField?: boolean
  /**
   * A refused preview: the group's currency as read just after (another
   * tab may have changed it), so a typed rate is asked for the right pair.
   */
  from?: CurrencyCode
}
export type RebaseOutcome =
  { status: 'ok'; plan: RebasePlan } | RebaseRejection | { status: 'unknown' }

const MESSAGES: Record<string, { message: string; rateField?: boolean }> = {
  NOT_AUTHENTICATED: { message: 'Your session ended. Sign in again.' },
  SESSION_CHANGED: {
    message:
      'You signed in as someone else in another tab. Reload to continue as them.',
  },
  NOT_OWNER: { message: 'Only the group’s owner can change the currency.' },
  NOT_A_MEMBER: { message: "You're no longer a member of this group." },
  SAME_CURRENCY: { message: 'That is already the group’s currency.' },
  UNSUPPORTED_CURRENCY: { message: 'Choose a supported currency.' },
  REBASE_LIMIT: {
    message: `This group has used all ${REBASE_CAP} currency changes.`,
  },
  REBASE_NOT_NEEDED: {
    message:
      'This group has no expenses or payments yet: change the currency in Details.',
  },
  FX_RATE_REQUIRED: {
    rateField: true,
    message: 'There’s no market rate for this pair. Enter a rate.',
  },
  MANUAL_RATE_NOT_ALLOWED: {
    message:
      'A current market rate is available now, so it is used instead of a typed one. Preview again.',
  },
  MANUAL_RATE_INVALID: {
    rateField: true,
    message:
      'Enter the rate as a positive number with up to 12 decimals, like 0.85.',
  },
  REBASE_AMOUNT_OUT_OF_RANGE: {
    message:
      'An amount would be too large in the new currency, so the group can’t change to it.',
  },
  REBASE_PREVIEW_STALE: {
    message:
      'The group changed since this preview. Check the new numbers, then confirm again.',
  },
  IDEMPOTENCY_CONFLICT: {
    message: 'This clashed with an earlier change. Reload before trying again.',
  },
}

/**
 * What the two RPCs raise themselves
 * (supabase/migrations/20261217100000_currency_rebase.sql), less
 * NOT_AUTHENTICATED; each settles a request (the receipt replays a
 * committed one before any of the state checks).
 */
export const REBASE_REFUSALS = new Set([
  'NULL_INPUT',
  'REVISION_INVALID',
  'REBASE_RATE_INVALID',
  'UNSUPPORTED_CURRENCY',
  'MANUAL_RATE_INVALID',
  'NOT_OWNER',
  'NOT_A_MEMBER',
  'IDEMPOTENCY_CONFLICT',
  'REBASE_PREVIEW_STALE',
  'SAME_CURRENCY',
  'REBASE_LIMIT',
  'REBASE_NOT_NEEDED',
  'MANUAL_RATE_NOT_ALLOWED',
  'FX_RATE_REQUIRED',
  'REBASE_AMOUNT_OUT_OF_RANGE',
])

export function rebaseOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
): RebaseRejection | { status: 'unknown' } {
  if (status === 0 || unansweredStatus(status) || !error) {
    return { status: 'unknown' }
  }
  const code = error.message ?? ''
  const known = MESSAGES[code]
  if (known) {
    const stale =
      code === 'REBASE_PREVIEW_STALE' &&
      (error.details === 'revision' || error.details === 'rate')
        ? error.details
        : undefined
    return { status: 'rejected', code, ...known, ...(stale && { stale }) }
  }
  if (status >= 400 && status < 500) {
    return {
      status: 'rejected',
      code: code || `HTTP_${status}`,
      message: "The currency couldn't be changed. Check it and try again.",
    }
  }
  return { status: 'unknown' }
}

/** Whether an outcome settles its request id (see manage.ts). */
export function rebaseSettles(outcome: RebaseOutcome): boolean {
  if (outcome.status === 'ok') return true
  if (outcome.status === 'unknown') return false
  return REBASE_REFUSALS.has(outcome.code)
}
