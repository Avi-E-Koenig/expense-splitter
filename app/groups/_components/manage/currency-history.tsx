import { currencyName, formatRate } from '@/lib/fx/display'
import type { RebaseEntry } from '@/lib/groups/rebase'
import { card } from './ui'

/**
 * The group's currency changes (#20's audit list), newest first, for
 * every member: from → to, the rate and where it came from, who confirmed
 * it and when, and any settled balance that rounding reopened.
 */
export function CurrencyHistory({
  rebases,
  members,
  locale,
}: {
  rebases: readonly RebaseEntry[]
  members: readonly { id: string; name: string; userId?: string | null }[]
  locale: string
}) {
  if (rebases.length === 0) return null
  const byUser = (userId: string | null) =>
    (userId && members.find((m) => m.userId === userId)?.name) ??
    'a former member'
  const byId = (id: string) =>
    members.find((m) => m.id === id)?.name ?? 'a former member'
  const day = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  return (
    <section aria-labelledby="currency-history" className={card}>
      <h2 id="currency-history" className="text-xl font-semibold">
        Currency history
      </h2>
      <ol className="space-y-3">
        {rebases.map((r) => {
          const reopened = r.balances.filter((b) => b.reopened)
          return (
            <li key={r.epoch} className="text-sm">
              <p className="font-semibold">
                <span aria-hidden="true">
                  {r.from} → {r.to}
                </span>
                <span className="sr-only">
                  {currencyName(r.from, locale)} to {currencyName(r.to, locale)}
                </span>
              </p>
              <p className="font-mono text-xs text-text-secondary">
                <span aria-hidden="true">
                  {formatRate(r.from, r.to, r.rate, locale)}
                </span>
                <span className="sr-only">
                  1 {currencyName(r.from, locale)} equals {r.rate}{' '}
                  {currencyName(r.to, locale)}
                </span>
                {' · '}
                <span>
                  {r.source === 'manual'
                    ? 'Manual rate'
                    : r.stale
                      ? 'Market rate (outdated)'
                      : 'Market rate'}
                </span>
              </p>
              <p className="text-text-secondary">
                By {byUser(r.createdBy)} ·{' '}
                <time dateTime={r.createdAt}>
                  {day.format(new Date(r.createdAt))}
                </time>
              </p>
              {reopened.length > 0 && (
                <p className="text-text-secondary">
                  Reopened: {reopened.map((b) => byId(b.memberId)).join(', ')}
                </p>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
