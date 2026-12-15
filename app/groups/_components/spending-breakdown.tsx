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
  group,
  expenses,
  emptyMessage,
}: {
  group: Group
  expenses: readonly ExpenseItem[]
  emptyMessage: string
}) {
  const { total, rows } = spendingBreakdown(expenses)
  return (
    <section aria-labelledby="breakdown" className="space-y-3">
      <h2 id="breakdown" className="text-xl font-semibold">
        By category
      </h2>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface px-4 py-8 text-center text-text-secondary">
          {emptyMessage}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <table className="w-full text-sm">
            <caption className="sr-only">
              Spending by category, in {group.currency}
            </caption>
            <thead className="text-left text-xs text-text-secondary">
              <tr className="border-b border-border-subtle">
                <th scope="col" className="px-4 py-2 font-semibold">
                  Category
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  Total
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  Share
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {rows.map((row) => (
                <tr key={row.name}>
                  <th scope="row" className="px-4 py-3 text-left font-normal">
                    <span className="flex items-start gap-2">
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
                    <span
                      aria-hidden="true"
                      className="mt-2 block h-1 rounded-full bg-bg-tertiary"
                    >
                      <span
                        className="block h-1 rounded-full bg-accent"
                        style={{ width: `${row.tenths / 10}%` }}
                      />
                    </span>
                  </th>
                  <td className="px-4 py-3 text-right align-top">
                    <Money minor={row.total} currency={group.currency} />
                  </td>
                  <td className="px-4 py-3 text-right align-top font-mono tabular-nums">
                    {percentLabel(row.tenths)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-border">
                <th scope="row" className="px-4 py-3 text-left font-semibold">
                  Total
                </th>
                <td className="px-4 py-3 text-right font-semibold">
                  <Money minor={total} currency={group.currency} />
                </td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">
                  {total > 0n ? '100%' : '—'}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  )
}
