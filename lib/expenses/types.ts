/**
 * The add-expense domain, shared by the form (client), the Server Action
 * and the tests. Amounts are bigint in memory and decimal strings on any
 * wire (the RPC, the action, localStorage), never JS numbers.
 */
import type { ManualRateArg, WriteFx } from '@/lib/fx/write-contract'
import type { CurrencyCode } from '@/lib/money/currencies'
import type { SplitArgs, SplitType } from './split-contract'

/** A member as the form needs them. `active` = not removed. */
export interface EntryMember {
  id: string
  name: string
  order: number
  active: boolean
  /**
   * Their avatar (#89: the payer and participant chips): the plain name
   * for the initials (`name` above may carry the deleted-account mark,
   * whose "(" must not become an initial) and their colour. Optional:
   * test contexts may leave it out; a chip without it shows the name only.
   */
  avatar?: { name: string; color: string }
  /**
   * Their account was deleted (#28): still choosable, but not ticked in a
   * new expense's default split (Avi, 2026-12-16).
   */
  accountDeleted?: boolean
}

export interface EntryCategory {
  id: string
  name: string
  /** Its Lucide icon name (an optimistic edit's row shows it, #166). */
  icon?: string
}

/** What the form is for: who is looking, at which group, on which day. */
export interface EntryContext {
  /** The signed-in user the page was rendered for. */
  userId: string
  groupId: string
  /** The page's number-format locale (#27); en-US when absent. */
  locale?: string
  /** The group's currency: what balances are kept in. */
  currency: CurrencyCode
  members: EntryMember[]
  categories: EntryCategory[]
  /** The user's member id in this group. */
  meId: string
  /** Today in the user's zone, YYYY-MM-DD. */
  today: string
  /**
   * The split methods save_expense takes (the snapshot's
   * capabilities.split_types, #10). Absent: equal only.
   */
  splitTypes?: readonly SplitType[]
  /**
   * The group’s currency epoch (#20: one per rebase, 0 before any) and
   * its rebases, newest first: what a row saved at an earlier epoch is
   * composed through on read. Absent: no rebase.
   */
  currencyEpoch?: number
  rebases?: readonly RebaseStep[]
}

/** One currency rebase: from epoch − 1 to epoch, 1 from = rate to. */
export interface RebaseStep {
  epoch: number
  from: CurrencyCode
  to: CurrencyCode
  rate: string
}

/** The form's values, as typed. Everything a user can change. */
export interface Draft {
  amount: string
  description: string
  payerId: string
  participantIds: string[]
  occurredOn: string
  categoryId: string
  notes: string
  splitType: SplitType
  /** Per member, as typed: an amount, a percentage or a share count. */
  splitInputs: Record<string, string>
  /** The expense's currency (#12, edits too since #165). Absent: the group's. */
  currency?: CurrencyCode
  /** A typed rate, "1 currency = rate group currency" (#12); '' = market. */
  manualRate?: string
  /**
   * The group currency the typed rate was entered against (#165): after a
   * rebase it means nothing for the new one, and is refused, not reused.
   */
  manualRateTo?: CurrencyCode
}

/**
 * save_expense's arguments (supabase/migrations/*_save_expense.sql). The
 * split arguments (#10) are sent only for a non-equal split, the manual
 * rate (#12) only when one was typed.
 */
export interface SaveExpenseArgs extends SplitArgs, ManualRateArg {
  p_group_id: string
  p_request_id: string
  p_amount_minor: string
  p_currency: string
  p_payer_member_id: string
  p_participant_ids: string[]
  p_occurred_on: string
  p_category_id: string
  p_description: string
  p_notes: string | null
}

/**
 * save_expense's result, as the RPC returns it (strings for amounts). The
 * FX fields (#12) are absent only on a replay of an older receipt.
 */
export interface SavedExpense extends Partial<WriteFx> {
  expense_id: string
  replayed: boolean
  ledger_revision: string
  currency: string
  amount_minor: string
  group_amount_minor: string
  shares: { member_id: string; share_minor: string; owed_minor: string }[]
}

export type DraftField =
  | 'amount'
  | 'currency'
  | 'rate'
  | 'description'
  | 'payerId'
  | 'participantIds'
  | 'split'
  | 'occurredOn'
  | 'categoryId'
  | 'notes'

/** Fields that live in the collapsed "Details" section. */
export const DETAIL_FIELDS: ReadonlySet<DraftField> = new Set([
  'payerId',
  'participantIds',
  'split',
  'occurredOn',
  'categoryId',
  'notes',
])

/**
 * How a save ended, from the client's point of view.
 * - saved: the server confirmed (first time or a replay).
 * - rejected: the server refused it and wrote nothing. The next submit
 *   (the corrected draft) takes a fresh request id.
 * - unknown: no answer (network, abort, a 5xx). It may or may not have
 *   been written: retry the SAME payload with the SAME id.
 */
export type SaveOutcome =
  | { status: 'saved'; result: SavedExpense }
  | {
      status: 'rejected'
      code: string
      message: string
      field?: DraftField
      /** The group changed under the form (e.g. a member was removed). */
      stale?: boolean
    }
  | { status: 'unknown' }
