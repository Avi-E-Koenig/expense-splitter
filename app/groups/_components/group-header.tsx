import Link from 'next/link'
import type { ReactNode } from 'react'
import { memberName } from '@/lib/dashboard/present'
import type { ActivityItem, Group, Member } from '@/lib/dashboard/rows'
import { plural } from './activity-list'
import { Avatar, Money } from './money'

/**
 * Up to this many faces fit the header at 320px beside the member count;
 * past it, the first MAX_AVATARS - 1 and a "+N" chip.
 */
export const MAX_AVATARS = 6

export function shownAvatars<T>(members: T[]): T[] {
  return members.length > MAX_AVATARS
    ? members.slice(0, MAX_AVATARS - 1)
    : members
}

export function GroupHeader({
  locale,
  group,
  members,
  activity,
  action,
}: {
  /** The page's number-format locale (#27). */
  locale: string
  group: Group
  members: Member[]
  activity: ActivityItem[]
  /** The page's main action (Add expense), beside the title. */
  action?: ReactNode
}) {
  let total = 0n
  let count = 0
  for (const item of activity) {
    if (item.kind === 'expense') {
      total += item.groupAmount
      count++
    }
  }
  const active = members.filter((m) => !m.removed)
  return (
    <header className="border-b border-border-subtle pb-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-3xl font-extrabold [overflow-wrap:anywhere]">
          {group.name}
        </h1>
        {action}
      </div>
      {group.description && (
        <p className="mt-1 text-text-secondary">{group.description}</p>
      )}
      <dl className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <div className="flex items-baseline gap-1.5">
          <dt className="sr-only">Total spent</dt>
          <dd className="font-semibold">
            <Money locale={locale} minor={total} currency={group.currency} />
          </dd>
          <dd aria-hidden="true" className="text-text-secondary">
            total spent
          </dd>
        </div>
        <div>
          <dt className="sr-only">Expenses</dt>
          {/* Like the total: the number in mono, the word in body text. */}
          <dd className="text-text-secondary">
            <span className="font-mono">{count}</span>{' '}
            {count === 1 ? 'expense' : 'expenses'}
          </dd>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <dt className="sr-only">Members</dt>
          {/* The faces are decoration; the names are in the text below. */}
          <dd aria-hidden="true" className="flex -space-x-1.5">
            {shownAvatars(active).map((m) => (
              <Avatar key={m.id} name={m.name} color={m.color} />
            ))}
            {active.length > MAX_AVATARS && (
              <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-bg-tertiary px-1.5 font-mono text-[0.625rem] font-bold text-text-primary">
                +{active.length - (MAX_AVATARS - 1)}
              </span>
            )}
          </dd>
          <dd className="text-text-secondary">
            {plural(active.length, 'member')}
            {active.length > 0 && (
              <span className="sr-only">
                : {active.map(memberName).join(', ')}
              </span>
            )}
          </dd>
        </div>
      </dl>
      {/* Every member may look; the page decides who can change (#16). */}
      <p className="mt-2 text-sm">
        <Link
          href={`/groups/${group.id}/settings`}
          className="inline-flex min-h-11 items-center font-semibold text-accent underline-offset-4 hover:underline"
        >
          Group settings
        </Link>
      </p>
    </header>
  )
}
