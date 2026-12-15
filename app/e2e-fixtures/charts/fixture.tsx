'use client'

import { useState } from 'react'
import { CategoryDonut } from '@/components/charts/category-donut'
import { ChartExportProvider } from '@/components/charts/export-context'
import { MemberChart } from '@/components/charts/member-chart'
import { SpendingChart } from '@/components/charts/spending-chart'
import { exportRange } from '@/lib/charts/export'
import {
  categoryBreakdown,
  chartExpenses,
  memberContributions,
  spendingOverTime,
} from '@/lib/charts/shape'
import type { ChartFilters } from '@/lib/charts/types'
import { activity, extremeActivity, extremeMembers, members } from './data'

const FILTERS: { label: string; filters: ChartFilters }[] = [
  { label: 'All', filters: {} },
  { label: 'Food & Drink', filters: { categories: ['Food & Drink'] } },
  { label: 'Paid by or for Sam', filters: { memberIds: ['sam'] } },
  { label: 'Mar 20 onwards', filters: { from: '2024-03-20' } },
  { label: 'Nothing', filters: { from: '2025-01-01' } },
]

const DATA = {
  trip: { activity, members, groupName: 'Trip to Japan' },
  extreme: {
    activity: extremeActivity,
    members: extremeMembers,
    // The longest a group name can be (100 characters).
    groupName: `${'Wolfeschlegelsteinhausenbergerdorff '.repeat(2)}reunion ${'x'.repeat(20)}`,
  },
}

// Colours follow the unfiltered order, so a filter never repaints a slice.
const colorOrderOf = (items: typeof activity) =>
  categoryBreakdown(chartExpenses(items)).slices.map((s) => s.name)

export function ChartsFixture() {
  const [active, setActive] = useState(0)
  const [data, setData] = useState<keyof typeof DATA>('trip')
  const { activity, members, groupName } = DATA[data]
  const colorOrder = colorOrderOf(activity)
  const { filters } = FILTERS[active]
  const expenses = chartExpenses(activity, filters)
  return (
    <>
      <h1 className="mb-4 text-2xl font-extrabold">Charts fixture</h1>
      <div
        role="group"
        aria-label="Filter"
        className="mb-6 flex flex-wrap gap-2"
      >
        {FILTERS.map((f, i) => (
          <button
            key={f.label}
            type="button"
            aria-pressed={i === active}
            onClick={() => setActive(i)}
            className="min-h-11 rounded-md border border-border px-3 text-sm aria-pressed:bg-accent-subtle aria-pressed:font-semibold"
          >
            {f.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-pressed={data === 'extreme'}
        onClick={() => setData((d) => (d === 'trip' ? 'extreme' : 'trip'))}
        className="mb-6 min-h-11 rounded-md border border-border px-3 text-sm aria-pressed:bg-accent-subtle"
      >
        Extreme data
      </button>
      <ChartExportProvider
        info={{
          groupName,
          currency: 'USD',
          ...exportRange(expenses, filters),
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <SpendingChart
            series={spendingOverTime(expenses, filters)}
            currency="USD"
          />
          <CategoryDonut
            breakdown={categoryBreakdown(expenses)}
            currency="USD"
            colorOrder={colorOrder}
          />
          <MemberChart
            rows={memberContributions(expenses, members)}
            currency="USD"
          />
        </div>
      </ChartExportProvider>
    </>
  )
}
