'use client'

import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'

/**
 * Below lg the group list folds behind a button (disclosure pattern:
 * aria-expanded + aria-controls) so the balance card stays near the top;
 * from lg up it's a sidebar and always shown. Not <details>: it can't be
 * forced open by a media query in every browser we support.
 *
 * Starts closed; a new group page remounts it (the layout is per group),
 * so it closes again after choosing a group.
 */
export function NavDisclosure({
  current,
  children,
}: {
  current: string
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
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
            {current}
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
