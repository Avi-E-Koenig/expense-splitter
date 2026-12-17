import type { NextRequest } from 'next/server'
import {
  applyFilters,
  effectiveFilters,
  parseFilters,
} from '@/lib/dashboard/filters'
import { currentUserId, loadDashboard } from '@/lib/dashboard/queries'
import type { ExpenseItem } from '@/lib/dashboard/rows'
import { exportFilename, groupExpensesCsv } from '@/lib/export/group-export'
import { isUuid } from '@/lib/uuid'

/**
 * GET /groups/<id>/export.csv: the group's expenses as the page shows them
 * (every active filter, newest first) as a CSV download (#23).
 *
 * Signed out, the proxy answers first with the app's sign-in redirect (the
 * same for any id). Signed in, the same read as the page, through RLS: a
 * group the caller can't see is a 404, like the page (and so is a missing
 * session, should the proxy ever let one through). Private and never stored: it is one member's view
 * of the group's money.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const id = (await params).id.toLowerCase()
  if (!isUuid(id)) return notFound()
  const [dashboard, userId] = await Promise.all([
    loadDashboard(id),
    currentUserId(),
  ])
  if (!dashboard || !userId) return notFound()

  const search: Record<string, string | string[]> = {}
  for (const key of new Set(request.nextUrl.searchParams.keys())) {
    const values = request.nextUrl.searchParams.getAll(key)
    search[key] = values.length === 1 ? values[0]! : values
  }
  const filters = effectiveFilters(
    parseFilters(search, {
      categories: dashboard.categories.map((c) => c.name),
      memberIds: dashboard.members.map((m) => m.id),
    }),
  )
  const expenses = applyFilters(dashboard.activity, filters).filter(
    (item): item is ExpenseItem => item.kind === 'expense',
  )
  const csv = groupExpensesCsv(
    dashboard.group.currency,
    dashboard.members,
    expenses,
  )
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${exportFilename(dashboard.group.name, filters)}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function notFound() {
  return new Response('Not found', {
    status: 404,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
