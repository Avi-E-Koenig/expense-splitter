'use client'

import { ChevronDown } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useId, useState } from 'react'
import { isCurrentGroup } from './nav-link'

/**
 * Below lg the group list folds behind a button (disclosure pattern:
 * aria-expanded + aria-controls) so the balance card stays near the top;
 * from lg up it's a sidebar and always shown. Not <details>: it can't be
 * forced open by a media query in every browser we support.
 *
 * Closes when the URL changes (a group was chosen); the layout holding it
 * stays mounted, so that's done here.
 */
export function NavDisclosure({
  groups,
  children,
}: {
  groups: { id: string; name: string }[]
  children: React.ReactNode
}) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const [openedAt, setOpenedAt] = useState(pathname)
  // Adjusting state while rendering (React's pattern for "reset on prop
  // change"): a new URL closes the list.
  if (openedAt !== pathname) {
    setOpenedAt(pathname)
    setOpen(false)
  }
  const id = useId()
  const current = groups.find((g) => isCurrentGroup(pathname, g.id))
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-left text-sm lg:hidden"
      >
        <span className="min-w-0">
          <span className="text-text-secondary">Groups: </span>
          <span className="font-semibold [overflow-wrap:anywhere]">
            {current?.name ?? 'choose a group'}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`size-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div
        id={id}
        className={`${open ? 'mt-2 block' : 'hidden'} lg:mt-0 lg:block`}
      >
        <h2 className="mb-2 hidden px-3 font-mono text-xs tracking-wider text-text-tertiary uppercase lg:block">
          Groups
        </h2>
        {children}
      </div>
    </>
  )
}
