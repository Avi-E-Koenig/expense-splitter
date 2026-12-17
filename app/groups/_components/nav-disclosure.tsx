'use client'

import { ChevronDown } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useId, useRef, useState } from 'react'
import { isCurrentGroup } from './nav-link'

/**
 * Below lg the group list folds behind a button (disclosure pattern:
 * aria-expanded + aria-controls) so the balance card stays near the top;
 * from lg up it's a sidebar and always shown. Not <details>: it can't be
 * forced open by a media query in every browser we support.
 *
 * Choosing a group closes the list and returns focus to the button:
 * the chosen link is about to be hidden, and focus left on a hidden
 * element is lost. It also closes when the URL changes another way (back,
 * forward); the layout holding it stays mounted, so that's done here.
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
  const button = useRef<HTMLButtonElement>(null)
  // Only while the button is shown (below lg): from lg up the list is
  // always visible and focus stays on the link.
  const onListClick = (event: React.MouseEvent) => {
    const toggle = button.current
    if (!toggle || getComputedStyle(toggle).display === 'none') return
    if (!(event.target as Element).closest('a')) return
    setOpen(false)
    toggle.focus()
  }
  const current = groups.find((g) => isCurrentGroup(pathname, g.id))
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-left text-sm lg:hidden"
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
      {/* Link activations bubble here (mouse and keyboard both click). */}
      <div
        id={id}
        onClick={onListClick}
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
