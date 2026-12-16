import Link from 'next/link'
import type { ActivityItem, Group, Member } from '@/lib/dashboard/rows'

/**
 * A new group's welcome (#16): shown until the first expense or payment,
 * it says what to do next. With only you in the group, adding people
 * comes first.
 */
export function GroupWelcome({
  group,
  members,
  activity,
}: {
  group: Group
  members: readonly Member[]
  activity: readonly ActivityItem[]
}) {
  if (activity.length > 0) return null
  const alone = members.filter((m) => !m.removed).length < 2
  return (
    <section
      aria-labelledby="welcome"
      className="mt-6 space-y-2 rounded-xl border border-border bg-surface p-4"
    >
      <h2 id="welcome" className="text-xl font-semibold">
        Welcome to {group.name}
      </h2>
      <ol className="list-decimal space-y-1 pl-5">
        <li className={alone ? 'font-semibold' : undefined}>
          <Link
            href={`/groups/${group.id}/settings`}
            className="text-accent underline underline-offset-4"
          >
            Add the people you share costs with
          </Link>
          {!alone && ' (done)'}
        </li>
        <li className={alone ? undefined : 'font-semibold'}>
          Add your first expense with the Add expense button.
        </li>
      </ol>
    </section>
  )
}
