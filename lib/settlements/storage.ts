/**
 * Unconfirmed settlements: record_settlement requests sent without a
 * definite answer, kept for an unchanged retry. Their own key space
 * ("unconfirmed-settlement"), apart from the expense form's
 * ("unconfirmed"), and each read validates the shape it expects, so
 * neither form ever picks up the other's request.
 */
import { manualRateArgShape } from '@/lib/fx/write-contract'
import { UUID, unconfirmedStore, type Unconfirmed } from '@/lib/ledger/requests'
import type { RecordSettlementArgs } from './types'

export type UnconfirmedSettlement = Unconfirmed<RecordSettlementArgs>

const isString = (v: unknown): v is string => typeof v === 'string'

function isArgs(v: unknown, groupId: string): v is RecordSettlementArgs {
  if (!v || typeof v !== 'object') return false
  const a = v as Record<string, unknown>
  return (
    a.p_group_id === groupId &&
    isString(a.p_request_id) &&
    UUID.test(a.p_request_id) &&
    isString(a.p_from_member) &&
    UUID.test(a.p_from_member) &&
    isString(a.p_to_member) &&
    UUID.test(a.p_to_member) &&
    isString(a.p_amount_minor) &&
    /^[1-9]\d{0,14}$/.test(a.p_amount_minor) &&
    isString(a.p_currency) &&
    isString(a.p_occurred_on) &&
    (a.p_note === null || isString(a.p_note)) &&
    // #12: plus the typed rate, when there was one (a string).
    Object.keys(a).length === 8 + (manualRateArgShape(a) ?? NaN)
  )
}

const store = unconfirmedStore('unconfirmed-settlement', isArgs)

export const readUnconfirmedSettlement = store.read
export const writeUnconfirmedSettlement = store.write
export const clearUnconfirmedSettlement = store.clear
