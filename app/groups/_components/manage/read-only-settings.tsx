import { memberName } from '@/lib/dashboard/present'
import { Avatar } from '../money'
import type { ManagedMember } from './members-manager'

/**
 * A group's settings for a member who isn't the owner: the details and
 * active members, read-only. A deleted account is marked (#28).
 */
export function ReadOnlySettings({
  group,
  members,
}: {
  group: { name: string; description: string | null; currency: string }
  members: ManagedMember[]
}) {
  const shown = members.filter((m) => !m.removed)
  return (
    <>
      <p className="rounded-md bg-bg-secondary p-3 text-sm">
        Only the group’s owner can change its details and members, or delete it.
        Anyone in the group can add and delete categories.
      </p>
      <section
        aria-labelledby="details"
        className="space-y-2 rounded-xl border border-border bg-surface p-4"
      >
        <h2 id="details" className="text-xl font-semibold">
          Details
        </h2>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="font-semibold">Name</dt>
          <dd className="[overflow-wrap:anywhere]">{group.name}</dd>
          {group.description && (
            <>
              <dt className="font-semibold">Description</dt>
              <dd className="[overflow-wrap:anywhere]">{group.description}</dd>
            </>
          )}
          <dt className="font-semibold">Currency</dt>
          <dd>{group.currency}</dd>
        </dl>
      </section>
      <section
        aria-labelledby="members"
        className="space-y-2 rounded-xl border border-border bg-surface p-4"
      >
        <h2 id="members" className="text-xl font-semibold">
          Members
        </h2>
        <ul className="space-y-2">
          {shown.map((m) => (
            <li key={m.id} className="flex items-center gap-3">
              <Avatar name={m.name} color={m.color} size="size-8" />
              <span className="[overflow-wrap:anywhere]">
                {memberName(m)}
                {m.isYou && ' (you)'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
