'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/** True when `pathname` is this group's page (ids compare in lower case). */
export function isCurrentGroup(pathname: string, groupId: string): boolean {
  return pathname.toLowerCase() === `/groups/${groupId.toLowerCase()}`
}

/**
 * A group link marked aria-current="page" while it's the open group. From
 * the URL, client-side: the layout holding the nav stays mounted across
 * group switches, so it can't take the id from the server.
 */
export function NavLink({
  groupId,
  children,
}: {
  groupId: string
  children: React.ReactNode
}) {
  const here = isCurrentGroup(usePathname(), groupId)
  return (
    <Link
      href={`/groups/${groupId}`}
      aria-current={here ? 'page' : undefined}
      className={`flex flex-wrap content-center items-baseline justify-between gap-x-3 rounded-lg border-l-4 px-3 py-2 text-sm hover:bg-bg-tertiary max-lg:min-h-11 ${
        // Not a tinted background: small owed/owe text on a tint falls
        // under 4.5:1 in the light theme.
        here
          ? 'border-accent bg-surface font-semibold shadow-sm'
          : 'border-transparent'
      }`}
    >
      {children}
    </Link>
  )
}
