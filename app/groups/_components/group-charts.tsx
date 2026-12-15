import { CategoryDonut } from '@/components/charts/category-donut'
import { ChartExportProvider } from '@/components/charts/export-context'
import { MemberChart } from '@/components/charts/member-chart'
import { SpendingChart } from '@/components/charts/spending-chart'
import { exportRange, type ExportInfo } from '@/lib/charts/export'
import {
  categoryBreakdown,
  chartExpenses,
  memberContributions,
  spendingOverTime,
} from '@/lib/charts/shape'
import type { ChartFilters } from '@/lib/charts/types'
import type { ActivityItem, Group, Member } from '@/lib/dashboard/rows'

/**
 * The dashboard's charts, last in reading order (spec #1: position →
 * settle → activity → charts). Shaped on the server from the snapshot the
 * page already loaded; the charts hydrate for keyboard, tooltips and PNG
 * export, which guests get too.
 *
 * `filters` takes the dashboard's filters once #14 lands; until then the
 * charts show all expenses. Colours follow the unfiltered category order,
 * so a filter never repaints a category.
 */
export function GroupCharts({
  group,
  members,
  activity,
  filters = {},
}: {
  group: Group
  members: readonly Member[]
  activity: readonly ActivityItem[]
  filters?: ChartFilters
}) {
  const all = chartExpenses(activity)
  const expenses = chartExpenses(activity, filters)
  const colorOrder = categoryBreakdown(all).slices.map((s) => s.name)
  const info: ExportInfo = {
    groupName: group.name,
    currency: group.currency,
    ...exportRange(expenses, filters),
  }
  const emptyMessage = all.length === 0 ? 'No expenses yet.' : undefined

  return (
    <section aria-labelledby="charts" className="space-y-4">
      <h2 id="charts" className="text-xl font-semibold">
        Spending
      </h2>
      <ChartExportProvider info={info}>
        <div className="space-y-6">
          <SpendingChart
            series={spendingOverTime(expenses, filters)}
            currency={group.currency}
            emptyMessage={emptyMessage}
          />
          <CategoryDonut
            breakdown={categoryBreakdown(expenses)}
            currency={group.currency}
            colorOrder={colorOrder}
            emptyMessage={emptyMessage}
          />
          <MemberChart
            rows={memberContributions(expenses, members)}
            currency={group.currency}
            emptyMessage={emptyMessage}
          />
        </div>
      </ChartExportProvider>
    </section>
  )
}
