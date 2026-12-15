import Link from 'next/link'
import type { GroupListEntry } from '@/lib/dashboard/queries'
import { position } from '@/lib/dashboard/present'
import { NavDisclosure } from './nav-disclosure'
import { SignedAmount, TONE_TEXT } from './money'

const STATE = { owed: 'you are owed', owe: 'you owe', settled: 'settled up' }

/** The user's groups with their net in each; the open one is aria-current. */
export function GroupNav({
  groups,
  currentId,
}: {
  groups: GroupListEntry[]
  currentId: string
}) {
  const current = groups.find((g) => g.id === currentId)
  return (
    <nav aria-label="Groups">
      <NavDisclosure current={current?.name ?? 'Groups'}>
        <ul className="space-y-1">
          {groups.map((g) => {
            const here = g.id === currentId
            const tone =
              g.yourNet === null ? null : position(g.yourNet, g.currency).tone
            return (
              <li key={g.id}>
                <Link
                  href={`/groups/${g.id}`}
                  aria-current={here ? 'page' : undefined}
                  className={`flex flex-wrap items-baseline justify-between gap-x-3 rounded-lg border-l-4 px-3 py-2 text-sm hover:bg-bg-tertiary ${
                    // Not a tinted background: small owed/owe text on a tint
                    // falls under 4.5:1 in the light theme.
                    here
                      ? 'border-accent bg-surface font-semibold shadow-sm'
                      : 'border-transparent'
                  }`}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {g.name}
                  </span>
                  {tone && g.yourNet !== null && (
                    <span className={`text-xs ${TONE_TEXT[tone]}`}>
                      <span className="sr-only">{STATE[tone]} </span>
                      <SignedAmount net={g.yourNet} currency={g.currency} />
                    </span>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      </NavDisclosure>
    </nav>
  )
}
