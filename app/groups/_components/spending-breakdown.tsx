import { percentLabel, spendingBreakdown } from '@/lib/dashboard/breakdown'
import type { ExpenseItem, Group } from '@/lib/dashboard/rows'
import { CategoryIcon } from './activity-list'
import { Money } from './money'

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/**
 * Totals and shares by category (#14), over the expenses the filters
 * matched; settlements are never spending. Every category used appears,
 * custom ones included. Each share is also drawn as a bar, but the
 * percentage is always written out: the bar is never the only cue.
 */
export function SpendingBreakdown({
  locale,
  group,
  expenses,
  emptyMessage,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  group: Group
  expenses: readonly ExpenseItem[]
  emptyMessage: string
}) {
  const { total, rows } = spendingBreakdown(expenses)
  return (
    <section aria-labelledby="breakdown" className="space-y-3">
      <h2 id="breakdown" className="text-xl font-semibold">
        Category totals
      </h2>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface px-4 py-8 text-center text-text-secondary">
          {emptyMessage}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-surface">
          <ul
            aria-label={`Category totals, in ${group.currency}`}
            className="divide-y divide-border-subtle"
          >
            {rows.map((row) => (
              <li key={row.name} className="px-4 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="flex min-w-0 items-start gap-2">
                    <span className="mt-0.5 text-text-secondary">
                      <CategoryIcon name={row.icon} />
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-medium">{row.name}</span>
                      <span className="block text-xs text-text-secondary">
                        {plural(row.count, 'expense')}
                      </span>
                    </span>
                  </span>
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                    <Money
                      locale={locale}
                      minor={row.total}
                      currency={group.currency}
                    />
                    <span className="font-mono text-sm text-text-secondary tabular-nums">
                      {percentLabel(row.tenths)}
                    </span>
                  </span>
                </div>
                <span
                  aria-hidden="true"
                  className="mt-2 block h-1 rounded-full bg-bg-tertiary"
                >
                  <span
                    className="block h-1 rounded-full bg-accent"
                    style={{ width: `${row.tenths / 10}%` }}
                  />
                </span>
              </li>
            ))}
          </ul>
          <p className="flex flex-wrap items-baseline justify-between gap-x-4 border-t border-border px-4 py-3 font-semibold">
            <span>Total</span>
            <Money locale={locale} minor={total} currency={group.currency} />
          </p>
        </div>
      )}
    </section>
  )
}
