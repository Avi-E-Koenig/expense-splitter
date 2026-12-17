import {
  Bed,
  Car,
  ChevronDown,
  Ellipsis,
  HandCoins,
  House,
  type LucideIcon,
  ShoppingBag,
  ShoppingCart,
  Ticket,
  Utensils,
  Zap,
} from 'lucide-react'
import { createElement, type ReactNode } from 'react'
import {
  activityTotals,
  type ActivityTotals,
} from '@/lib/dashboard/activity-page'
import type {
  ActivityItem,
  ExpenseItem,
  Group,
  Member,
  RowFx,
  SettlementItem,
} from '@/lib/dashboard/rows'
import { currencyName, formatRate, rateLabel } from '@/lib/fx/display'
import type { CurrencyCode } from '@/lib/money/currencies'
import { memberName } from '@/lib/dashboard/present'
import { ExpenseActions, SettlementActions } from './edit/ledger-edit'
import { Avatar, Money } from './money'
import { DAY_HOST, RelativeDay } from './relative-day'

// categories.icon holds a Lucide name; these are the predefined nine.
// A Map, not an object: a name like "constructor" must not find an
// inherited property. Anything else (custom categories, #13) gets
// Ellipsis until they get a picker.
export const CATEGORY_ICONS = new Map<string, LucideIcon>([
  ['utensils', Utensils],
  ['car', Car],
  ['bed', Bed],
  ['ticket', Ticket],
  ['shopping-bag', ShoppingBag],
  ['shopping-cart', ShoppingCart],
  ['zap', Zap],
  ['house', House],
  ['ellipsis', Ellipsis],
])

export function categoryIcon(name: string): LucideIcon {
  return CATEGORY_ICONS.get(name) ?? Ellipsis
}

// createElement, not <Icon />: the icon is picked from a fixed table, but
// a component variable assigned in render reads as a new component type.
export function CategoryIcon({ name }: { name: string }) {
  return createElement(categoryIcon(name), {
    'aria-hidden': true,
    className: 'size-4',
  })
}

const SPLIT_LABEL = {
  exact: 'Exact',
  percentage: 'Percentage',
  shares: 'Shares',
}

type Members = Map<string, Member>

function name(members: Members, id: string): string {
  const m = members.get(id)
  if (!m) return 'Unknown member'
  return m.isYou ? `${m.name} (you)` : memberName(m)
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-sm bg-bg-tertiary px-1.5 py-0.5 font-mono text-xs text-text-secondary">
      {children}
    </span>
  )
}

/**
 * The rate a foreign row was saved at (#12, docs/fx.md §7, Details): the
 * rate with its direction, spelled out for screen readers, and its source.
 */
function RateLine({
  locale,
  from,
  to,
  rate,
  fx,
}: {
  locale: string
  from: CurrencyCode
  to: CurrencyCode
  rate: string
  fx?: RowFx
}) {
  let shown: string
  let spoken: string
  try {
    shown = formatRate(from, to, rate, locale)
    spoken = rateLabel(from, to, rate, locale)
  } catch {
    // Not a stored-domain rate (a malformed read): the text as stored.
    shown = spoken = `1 ${from} = ${rate} ${to}`
  }
  return (
    <span className="block font-mono text-xs text-text-secondary">
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{spoken}</span>
      {fx?.source && <> · {sourceText(fx, locale)}</>}
      {fx?.staleAtSave && <> · outdated when saved</>}
    </span>
  )
}

/**
 * A row saved before a currency change (#20): its rate is to the group
 * currency of then, and its amount here is converted to today's at read
 * time (docs/fx.md §9). The stored row is unchanged.
 */
function RebasedNote({
  locale,
  quote,
  group,
}: {
  locale: string
  quote: CurrencyCode | undefined
  group: Group
}) {
  if (!quote || quote === group.currency) return null
  return (
    <span className="block font-mono text-xs text-text-secondary">
      Converted to <span aria-hidden="true">{group.currency}</span>
      <span className="sr-only">
        {currencyName(group.currency, locale)}
      </span>{' '}
      after a currency change
    </span>
  )
}

/** Market rate of <date>; Manual rate; Sample data. */
function sourceText(fx: RowFx, locale: string): string {
  if (fx.source === 'manual') return 'Manual rate'
  if (fx.source === 'seed') return 'Sample data'
  if (!fx.providerTs) return 'Market rate'
  // The provider's time, as a UTC date: the same on server and client.
  const day = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(fx.providerTs))
  return `Market rate of ${day}`
}

/** The row badge for a rate that was outdated when saved (§5, story 71). */
function OutdatedBadge() {
  return (
    <span className="rounded-sm border border-warning px-1.5 py-0.5 font-mono text-xs text-text-primary">
      Outdated rate
    </span>
  )
}

/**
 * The original amount first; a foreign one also shows what it came to in
 * the group currency (the figure the balances use).
 */
function Amounts({
  locale,
  amount,
  currency,
  groupAmount,
  group,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  amount: bigint
  currency: ExpenseItem['currency']
  groupAmount: bigint
  group: Group
}) {
  return (
    <span className="ml-auto flex flex-col items-end text-right">
      <Money
        locale={locale}
        minor={amount}
        currency={currency}
        className="font-medium"
      />
      {currency !== group.currency && (
        <span className="text-xs text-text-secondary">
          <span className="sr-only">converted: </span>≈{' '}
          <Money
            locale={locale}
            minor={groupAmount}
            currency={group.currency}
          />
        </span>
      )}
    </span>
  )
}

function ExpenseRow({
  locale,
  item,
  group,
  members,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  item: ExpenseItem
  group: Group
  members: Members
}) {
  const payer = members.get(item.payerId)
  const included = new Set(item.splits.map((s) => s.memberId))
  const excluded = [...members.values()].filter(
    (m) => !included.has(m.id) && !m.removed,
  )
  const foreign = item.currency !== group.currency
  return (
    <details className="group/row">
      <summary
        id={`row-expense-${item.id}`}
        data-row-focus
        className={`${DAY_HOST} flex cursor-pointer list-none flex-wrap items-start gap-3 px-4 py-3 hover:bg-bg-secondary [&::-webkit-details-marker]:hidden`}
      >
        <span className="rounded-lg bg-bg-tertiary p-2 text-text-secondary">
          <CategoryIcon name={item.category.icon} />
          <span className="sr-only">{item.category.name}</span>
        </span>
        <span className="min-w-12 flex-1">
          <span className="block font-medium [overflow-wrap:anywhere]">
            {item.description}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
            {payer && (
              <Avatar name={payer.name} color={payer.color} size="size-4" />
            )}
            <span>
              <span className="sr-only">paid by </span>
              {name(members, item.payerId)}
            </span>
            <RelativeDay day={item.occurredOn} />
            {item.splitType !== 'equal' && (
              <Badge>{SPLIT_LABEL[item.splitType]}</Badge>
            )}
            {item.recurring && <Badge>Repeats {item.recurring}</Badge>}
            {foreign && item.fx?.staleAtSave && <OutdatedBadge />}
          </span>
        </span>
        <Amounts
          locale={locale}
          amount={item.amount}
          currency={item.currency}
          groupAmount={item.groupAmount}
          group={group}
        />
        <ChevronDown
          aria-hidden="true"
          className="mt-1 size-4 shrink-0 text-text-tertiary transition-transform group-open/row:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="space-y-3 border-t border-border-subtle bg-bg-secondary px-4 py-3 text-sm">
        <ul aria-label="Shares" className="space-y-1">
          {item.splits.map((s) => (
            <li
              key={s.memberId}
              className="flex flex-wrap justify-between gap-x-3"
            >
              <span>{name(members, s.memberId)}</span>
              <span className="text-right">
                <Money
                  locale={locale}
                  minor={s.share}
                  currency={item.currency}
                />
                {foreign && (
                  <span className="text-text-secondary">
                    {' '}
                    (<span className="sr-only">converted: </span>≈{' '}
                    <Money
                      locale={locale}
                      minor={s.owed}
                      currency={group.currency}
                    />
                    )
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
        {excluded.length > 0 && (
          <p className="text-text-secondary">
            Not in this split:{' '}
            {excluded.map((m) => name(members, m.id)).join(', ')}
          </p>
        )}
        {/* #20: the rate is against the currency it was saved in; a row in
            a former group currency (rate 1) has none to show. */}
        {foreign && item.currency !== (item.fxQuote ?? group.currency) && (
          <RateLine
            locale={locale}
            from={item.currency}
            to={item.fxQuote ?? group.currency}
            rate={item.fxRate}
            fx={item.fx}
          />
        )}
        {foreign && (
          <RebasedNote locale={locale} quote={item.fxQuote} group={group} />
        )}
        {item.notes && <p className="text-text-secondary">{item.notes}</p>}
        <ExpenseActions item={item} />
      </div>
    </details>
  )
}

function SettlementRow({
  locale,
  item,
  group,
  members,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  item: SettlementItem
  group: Group
  members: Members
}) {
  const foreignSettlement = item.currency !== group.currency
  return (
    <div
      className={`${DAY_HOST} flex flex-wrap items-start gap-3 bg-owed-subtle px-4 py-3`}
    >
      <span className="rounded-lg bg-surface p-2 text-owed">
        <HandCoins aria-hidden="true" className="size-4" />
      </span>
      <span className="min-w-12 flex-1">
        <span className="block [overflow-wrap:anywhere]">
          <span className="font-medium">{name(members, item.from)}</span>
          <span className="text-text-secondary"> paid </span>
          <span className="font-medium">{name(members, item.to)}</span>
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="rounded-sm border border-owed px-1.5 py-0.5 font-mono text-text-primary">
            Settlement
          </span>
          <RelativeDay day={item.occurredOn} />
          {foreignSettlement && item.fx?.staleAtSave && <OutdatedBadge />}
        </span>
        {foreignSettlement &&
          item.fxRate &&
          item.currency !== (item.fxQuote ?? group.currency) && (
            <RateLine
              locale={locale}
              from={item.currency}
              to={item.fxQuote ?? group.currency}
              rate={item.fxRate}
              fx={item.fx}
            />
          )}
        {foreignSettlement && (
          <RebasedNote locale={locale} quote={item.fxQuote} group={group} />
        )}
        {item.note && (
          <span className="mt-1 block text-sm text-text-secondary">
            {item.note}
          </span>
        )}
      </span>
      <span className="ml-auto flex flex-col items-end gap-1">
        <Amounts
          locale={locale}
          amount={item.amount}
          currency={item.currency}
          groupAmount={item.groupAmount}
          group={group}
        />
        <SettlementActions
          item={item}
          label={`${name(members, item.from)} paid ${name(members, item.to)}`}
        />
      </span>
    </div>
  )
}

/**
 * Expenses and settlements, newest first. On a group page `activity` is
 * the pages loaded so far (#166): `totals` counts the whole list and
 * `footer` loads more.
 */
export function ActivityList({
  locale,
  group,
  members,
  activity,
  totals,
  footer,
  emptyMessage = 'No expenses or settlements yet.',
  exportHref,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  group: Group
  members: Member[]
  activity: ActivityItem[]
  /** The whole list's counts, when `activity` is only some of it. */
  totals?: ActivityTotals
  /** Below the rows: "Load more" (activity-pages.tsx). */
  footer?: ReactNode
  /** What an empty list says; the filters pass their own. */
  emptyMessage?: string
  /** The CSV export of the expenses listed (#23), with the active filters. */
  exportHref?: string
}) {
  const byId: Members = new Map(members.map((m) => [m.id, m]))
  const { expenses, settlements } = totals ?? activityTotals(activity)
  return (
    <section aria-labelledby="activity">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="activity" tabIndex={-1} className="text-xl font-semibold">
          Activity
        </h2>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <p className="font-mono text-xs text-text-secondary">
            {plural(expenses, 'expense')} · {plural(settlements, 'settlement')}
          </p>
          {/* A plain link (no prefetch): a route handler sends the file. */}
          {exportHref && expenses > 0 && (
            <a
              href={exportHref}
              download
              // Starts with the visible text (label in name, WCAG 2.5.3).
              aria-label={`Download CSV of the ${plural(expenses, 'expense')} listed`}
              className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline-offset-4 hover:underline"
            >
              Download CSV
            </a>
          )}
        </div>
      </div>
      {activity.length === 0 && expenses + settlements === 0 ? (
        <p className="rounded-xl border border-border bg-surface px-4 py-8 text-center text-text-secondary">
          {emptyMessage}
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border bg-surface">
          {activity.map((item) => (
            <li
              key={`${item.kind}-${item.id}`}
              data-row={`${item.kind}:${item.id}`}
            >
              {item.kind === 'expense' ? (
                <ExpenseRow
                  item={item}
                  group={group}
                  members={byId}
                  locale={locale}
                />
              ) : (
                <SettlementRow
                  item={item}
                  group={group}
                  members={byId}
                  locale={locale}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {footer}
    </section>
  )
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}
