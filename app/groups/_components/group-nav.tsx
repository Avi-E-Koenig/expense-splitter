import Link from 'next/link'
import type { GroupListEntry } from '@/lib/dashboard/queries'
import { position } from '@/lib/dashboard/present'
import { ClaimNotice } from './claim-notice'
import { GuestChangeCounter, GuestSidebarNote } from './guest-prompt'
import { NavDisclosure } from './nav-disclosure'
import { NavLink } from './nav-link'
import { SignedAmount, TONE_TEXT } from './money'

const STATE = { owed: 'you are owed', owe: 'you owe', settled: 'settled up' }

/** The user's groups with their net in each; the open one is aria-current. */
export function GroupNav({
  groups,
  locale,
  added = [],
  guestId,
}: {
  groups: GroupListEntry[]
  /** The page's number-format locale (#27). */
  locale: string
  /** Groups the user was just added to by email (#19), by name. */
  added?: string[]
  /** The guest's user id; absent for an account (#18 part C). */
  guestId?: string
}) {
  return (
    <nav aria-label="Groups">
      {guestId && <GuestChangeCounter userId={guestId} />}
      <ClaimNotice groups={added} />
      <NavDisclosure groups={groups.map(({ id, name }) => ({ id, name }))}>
        <ul className="space-y-1">
          {groups.map((g) => (
            <li key={g.id}>
              <NavLink groupId={g.id}>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {g.name}
                </span>
                <Net group={g} locale={locale} />
              </NavLink>
            </li>
          ))}
        </ul>
        <Link
          href="/groups/new"
          className="mt-2 flex min-h-11 items-center rounded-md px-3 font-semibold text-accent hover:bg-bg-secondary"
        >
          <span aria-hidden="true">+&nbsp;</span>New group
        </Link>
        <Link
          href="/settings"
          className="flex min-h-11 items-center rounded-md px-3 font-semibold text-text-secondary hover:bg-bg-secondary hover:text-text-primary"
        >
          Settings
        </Link>
        {guestId && <GuestSidebarNote />}
      </NavDisclosure>
    </nav>
  )
}

function Net({ group, locale }: { group: GroupListEntry; locale: string }) {
  // No balance to show: say so, never a made-up 0.
  if (group.yourNet === null) {
    return (
      <span className="text-xs text-text-secondary">
        <span aria-hidden="true">—</span>
        <span className="sr-only">balance unavailable</span>
      </span>
    )
  }
  const { tone } = position(group.yourNet, group.currency)
  return (
    <span className={`text-xs ${TONE_TEXT[tone]}`}>
      <span className="sr-only">{STATE[tone]} </span>
      <SignedAmount
        net={group.yourNet}
        currency={group.currency}
        locale={locale}
      />
    </span>
  )
}
