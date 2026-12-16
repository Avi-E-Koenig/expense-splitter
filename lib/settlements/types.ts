/**
 * The settle form's types: who paid whom, how much and when, and
 * record_settlement's request and result (docs/ledger-writes.md).
 */
import type { ManualRateArg, WriteFx } from '@/lib/fx/write-contract'
import type { CurrencyCode } from '@/lib/money/currencies'

/** A member as the settle form sees them: with their current net. */
export interface SettleMember {
  id: string
  name: string
  order: number
  removed: boolean
  /** Net in the group's minor units: + is owed, − owes. */
  net: bigint
}

/** What the settle form needs, from the snapshot the page shows. */
export interface SettleContext {
  userId: string
  groupId: string
  currency: CurrencyCode
  /** The page's number-format locale (#27); en-US when absent. */
  locale?: string
  /** The caller's own member, if the group has one linked to them. */
  meId: string | null
  /** "YYYY-MM-DD", the latest date a settlement may have. */
  today: string
  members: SettleMember[]
}

export interface SettleDraft {
  fromId: string
  toId: string
  /** As typed, in major units ("45.00"). */
  amount: string
  occurredOn: string
  note: string
  /** The payment's currency (#12). Absent: the group's. */
  currency?: CurrencyCode
  /** A typed rate, "1 currency = rate group currency" (#12); '' = market. */
  manualRate?: string
}

/** The form's fields, for errors and focus (`rate` is manualRate's). */
export type SettleField =
  'fromId' | 'toId' | 'amount' | 'currency' | 'rate' | 'occurredOn' | 'note'

/**
 * record_settlement's arguments: what the user entered, nothing derived.
 * The manual rate (#12) only when one was typed.
 */
export interface RecordSettlementArgs extends ManualRateArg {
  p_group_id: string
  p_request_id: string
  p_from_member: string
  p_to_member: string
  p_amount_minor: string
  p_currency: string
  p_occurred_on: string
  p_note: string | null
}

/**
 * record_settlement's result: every number a decimal string. The FX
 * fields (#12) are absent only on a replay of an older receipt.
 */
export interface RecordedSettlement extends Partial<WriteFx> {
  settlement_id: string
  replayed: boolean
  ledger_revision: string
  currency: string
  amount_minor: string
  group_amount_minor: string
  from_member: string
  to_member: string
  from_net_minor: string
  to_net_minor: string
  /** What the pair could still settle: min(|from net|, to net). */
  remaining_minor: string
}

export type SettleOutcome =
  | { status: 'saved'; result: RecordedSettlement }
  | {
      status: 'rejected'
      code: string
      message: string
      field?: SettleField
      /** Balances or members changed under the form: refresh. */
      stale?: boolean
    }
  | { status: 'unknown' }
