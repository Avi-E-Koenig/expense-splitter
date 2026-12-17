'use server'

import {
  activityPage,
  activityTotals,
  parseCursor,
  type ActivityTotals,
} from '@/lib/dashboard/activity-page'
import {
  applyFilters,
  effectiveFilters,
  parseFilters,
} from '@/lib/dashboard/filters'
import { readDashboard } from '@/lib/dashboard/read'
import type { ActivityItem } from '@/lib/dashboard/rows'
import { createActionClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/uuid'

export type ActivityPageOutcome =
  | {
      status: 'ok'
      items: ActivityItem[]
      hasMore: boolean
      /** The ledger revision these rows (and totals) are from. */
      ledgerRevision: string
      /** The whole filtered list's counts, at that revision. */
      totals: ActivityTotals
    }
  /** No session, another user's page, or a group this user can't see. */
  | { status: 'gone' }
  | { status: 'error' }

/**
 * More of a group's activity list (#166): the rows after `after`, or
 * every row through `through` (a reload of what the page had loaded),
 * with the page's filters (`search`, its query string). The same read as
 * the page (get_group_snapshot as the signed-in user, RLS applies), so a
 * row reads the same here as there, and the filters are the same code
 * over the whole ledger, not over what the browser has.
 *
 * Read-only and never throws to the client.
 */
export async function loadActivityAction(
  expectedUserId: string,
  groupId: string,
  search: string,
  request: { after?: unknown; through?: unknown },
): Promise<ActivityPageOutcome> {
  if (
    typeof expectedUserId !== 'string' ||
    typeof groupId !== 'string' ||
    !isUuid(groupId) ||
    typeof search !== 'string' ||
    search.length > 2000 ||
    typeof request !== 'object' ||
    request === null
  ) {
    return { status: 'error' }
  }
  const after = request.after == null ? null : parseCursor(request.after)
  const through = request.through == null ? null : parseCursor(request.through)
  if (
    (request.after != null && !after) ||
    (request.through != null && !through)
  ) {
    return { status: 'error' }
  }
  try {
    const supabase = await createActionClient()
    const { data: claims } = await supabase.auth.getClaims()
    const userId = claims?.claims?.sub
    if (typeof userId !== 'string' || userId !== expectedUserId) {
      return { status: 'gone' }
    }
    const dashboard = await readDashboard(
      supabase,
      groupId.toLowerCase(),
      userId,
    )
    if (!dashboard) return { status: 'gone' }
    const params: Record<string, string | string[]> = {}
    const query = new URLSearchParams(search)
    for (const key of new Set(query.keys())) {
      const values = query.getAll(key)
      params[key] = values.length === 1 ? values[0]! : values
    }
    const filters = effectiveFilters(
      parseFilters(params, {
        categories: dashboard.categories.map((c) => c.name),
        memberIds: dashboard.members.map((m) => m.id),
      }),
    )
    // The snapshot's activity is newest first (buildActivity).
    const shown = applyFilters(dashboard.activity, filters)
    const page = activityPage(shown, { after, through })
    return {
      status: 'ok',
      items: page.items,
      hasMore: page.hasMore,
      ledgerRevision: dashboard.ledgerRevision,
      totals: activityTotals(shown),
    }
  } catch (error) {
    console.error(
      'loadActivityAction failed:',
      error instanceof Error ? error.message : 'unknown error',
    )
    return { status: 'error' }
  }
}
