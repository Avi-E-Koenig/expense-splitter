/**
 * What the form keeps in localStorage, scoped to one user in one group:
 * - the last category they used (a default, nothing more), and
 * - unconfirmed saves: requests sent without a definite answer, one record
 *   per request id. Kept across reloads so the same request (same id, same
 *   payload) can be retried; a different user or group never sees them.
 *   Per request, not per group: two tabs saving at once each keep and clear
 *   only their own record.
 *
 * Everything read back is validated; anything malformed is dropped, never
 * trusted. A storage failure (private mode, quota) only loses the
 * convenience, never the save.
 */
import { manualRateArgShape } from '@/lib/fx/write-contract'
import { SplitError, splitArgsShape, splitWeights } from './split-contract'
import {
  readStored as read,
  storageKey as key,
  unconfirmedStore,
  UUID,
  writeStored as write,
  type Unconfirmed,
} from '@/lib/ledger/requests'
import type { EntryCategory, SaveExpenseArgs } from './types'

/** The last category used here, if it still exists in the group. */
export function readLastCategory(
  userId: string,
  groupId: string,
  categories: readonly EntryCategory[],
): string | null {
  const stored = read(key('last-category', userId, groupId))
  return typeof stored === 'string' && categories.some((c) => c.id === stored)
    ? stored
    : null
}

export function writeLastCategory(
  userId: string,
  groupId: string,
  categoryId: string,
): void {
  write(key('last-category', userId, groupId), categoryId)
}

export type UnconfirmedSave = Unconfirmed<SaveExpenseArgs>

const isString = (v: unknown): v is string => typeof v === 'string'

function isArgs(v: unknown, groupId: string): v is SaveExpenseArgs {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  return (
    a.p_group_id === groupId &&
    isString(a.p_request_id) &&
    UUID.test(a.p_request_id) &&
    isString(a.p_amount_minor) &&
    /^[1-9]\d{0,14}$/.test(a.p_amount_minor) &&
    isString(a.p_currency) &&
    isString(a.p_payer_member_id) &&
    Array.isArray(a.p_participant_ids) &&
    a.p_participant_ids.every(isString) &&
    isString(a.p_occurred_on) &&
    isString(a.p_category_id) &&
    isString(a.p_description) &&
    (a.p_notes === null || isString(a.p_notes)) &&
    splitArgsShape(a) !== null &&
    manualRateArgShape(a) !== null &&
    splitValuesValid(a as unknown as SaveExpenseArgs)
  )
}

/**
 * A stored split must be one the form could have sent: restoring turns its
 * values back into a draft (BigInt on exact amounts), so "abc" or a split
 * that doesn't add up is refused here instead of throwing there.
 */
function splitValuesValid(a: SaveExpenseArgs): boolean {
  if (!a.p_split_type || !a.p_split_values) return true
  try {
    splitWeights(
      a.p_split_type,
      BigInt(a.p_amount_minor),
      a.p_participant_ids.map((id, order) => ({
        id,
        order,
        value: a.p_split_values![order]!,
      })),
    )
    return true
  } catch (error) {
    if (error instanceof SplitError) return false
    throw error
  }
}

// The key space is "unconfirmed" (as before the settle form shared this
// code): records written by an earlier version are still found.
const store = unconfirmedStore('unconfirmed', isArgs)

/**
 * The most recent unconfirmed save for this user and group, or null.
 * Malformed records are dropped. Others are left alone: another tab may
 * still be waiting on its own. Retrying someone else's record from this tab
 * is safe anyway (same id, same payload: the server replays or saves once).
 */
export function readUnconfirmed(
  userId: string,
  groupId: string,
): UnconfirmedSave | null {
  return store.read(userId, groupId)
}

export function writeUnconfirmed(save: UnconfirmedSave): void {
  store.write(save)
}

/** Forget one request (its outcome is known, or the user gave it up). */
export function clearUnconfirmed(
  userId: string,
  groupId: string,
  requestId: string,
): void {
  store.clear(userId, groupId, requestId)
}
