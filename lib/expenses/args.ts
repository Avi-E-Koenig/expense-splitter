/**
 * Runtime checks for a Server Action's arguments: they come from the
 * network, whatever the TS types say. The RPC re-validates the values
 * themselves; this only guarantees the shape (and caps the sizes).
 */
import { manualRateArgShape } from '@/lib/fx/write-contract'
import { splitArgsShape } from './split-contract'
import type { SaveExpenseArgs } from './types'

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && UUID.test(v)

/**
 * save_expense's fields, `extra` more keys (an update's id + version), and
 * the split keys `splitKeys` accepts: by default a save's, none for equal
 * and both for any other split (#10). It returns how many keys they take,
 * or null for a wrong shape. Plus #12's optional p_manual_rate (a string).
 */
export function isSaveArgs(
  v: unknown,
  extra = 0,
  splitKeys: (a: Record<string, unknown>) => number | null = splitArgsShape,
): v is SaveExpenseArgs {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  const str = (k: string) => typeof a[k] === 'string'
  return (
    isUuid(a.p_group_id) &&
    isUuid(a.p_request_id) &&
    str('p_amount_minor') &&
    str('p_currency') &&
    str('p_payer_member_id') &&
    Array.isArray(a.p_participant_ids) &&
    a.p_participant_ids.length <= 20 &&
    a.p_participant_ids.every((x) => typeof x === 'string') &&
    str('p_occurred_on') &&
    str('p_category_id') &&
    str('p_description') &&
    (a.p_notes === null || str('p_notes')) &&
    Object.keys(a).length ===
      10 + extra + (splitKeys(a) ?? NaN) + (manualRateArgShape(a) ?? NaN)
  )
}
