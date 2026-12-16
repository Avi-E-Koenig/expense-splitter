/**
 * Custom categories (#14, on #72's RPCs): the name rule, each icon's
 * label, how many expenses each category holds, and the RPCs' refusals →
 * what the form shows. See docs/ledger-writes.md, "Custom categories".
 */

import type { ActivityItem } from '@/lib/dashboard/rows'
import {
  CATEGORY_REFUSALS,
  manageOutcomeOfError,
  type ManageField,
  type Rejection,
  type RpcError,
} from './manage'

export { CATEGORY_REFUSALS }

/** create_category's checks: characters of the stored name, and a group's own categories. */
export const CATEGORY_NAME_MAX = 40
export const CATEGORY_LIMIT = 50

/**
 * The icons a category can take, in public.category_icons()'s order, each
 * with the name the picker announces. The test pins this list to that
 * function and to the icons the rows render (activity-list.tsx).
 */
export const CATEGORY_ICON_LABELS = [
  { name: 'utensils', label: 'Food' },
  { name: 'car', label: 'Car' },
  { name: 'bed', label: 'Bed' },
  { name: 'ticket', label: 'Ticket' },
  { name: 'shopping-bag', label: 'Bag' },
  { name: 'shopping-cart', label: 'Cart' },
  { name: 'zap', label: 'Bolt' },
  { name: 'house', label: 'House' },
  { name: 'ellipsis', label: 'Dots' },
] as const

/**
 * Why a name would be refused, or undefined. The RPC normalizes to NFC,
 * then trims, then counts characters (Postgres code points, not UTF-16
 * units: an emoji is one), so the check counts the same form.
 */
export function categoryNameError(raw: string): string | undefined {
  const name = raw.normalize('NFC').trim()
  if (name === '') return 'Enter a name.'
  if (Array.from(name).length > CATEGORY_NAME_MAX) {
    return `Keep the name to ${CATEGORY_NAME_MAX} characters.`
  }
  return undefined
}

/**
 * Expenses per category name. Names are unique within a group (the
 * predefined nine and its own, compared NFC then lower-cased), so a name
 * identifies one category.
 *
 * The delete confirm shows this count, so it must cover EVERY expense:
 * pass get_group_snapshot's full activity (it has no LIMIT), never a page
 * of it. The delete names the revision that activity was read at, so the
 * count shown is exactly the number that moves (STALE_REVISION otherwise).
 */
export function expensesByCategory(
  activity: readonly ActivityItem[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of activity) {
    if (item.kind !== 'expense') continue
    const name = item.category.name
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}

const MESSAGES: Record<string, { message: string; field?: ManageField }> = {
  NAME_INVALID: {
    field: 'name',
    message: `Enter a name of up to ${CATEGORY_NAME_MAX} characters.`,
  },
  DUPLICATE_NAME: {
    field: 'name',
    message: 'This group already has a category with that name.',
  },
  ICON_INVALID: { field: 'icon', message: 'Choose an icon.' },
  CATEGORY_LIMIT: {
    message: `This group has ${CATEGORY_LIMIT} custom categories, the most allowed. Delete one first.`,
  },
  CATEGORY_NOT_FOUND: {
    message: 'That category is already gone. Reload to see the latest.',
  },
}

/**
 * The outcome of a failed create_category or delete_category call: the
 * category wording where it differs, else the group writes' (session,
 * revision, idempotency, no answer → unknown).
 */
export function categoryOutcomeOfError(
  error: RpcError | null | undefined,
  status: number,
): Rejection | { status: 'unknown' } {
  const outcome = manageOutcomeOfError(error, status)
  if (outcome.status !== 'rejected') return outcome
  const known = MESSAGES[outcome.code]
  if (!known) return outcome
  return { status: 'rejected', code: outcome.code, ...known }
}
