'use client'

import { useEffect, useRef } from 'react'

/**
 * A notice about what just happened on the way here, such as a Google
 * round trip that came back refused (#18). It takes focus on arrival, so
 * a screen reader reads it first and keyboard users start from it.
 * Focusable by script only (tabIndex -1).
 */
export function ArrivalNotice({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="mt-4 rounded-md border border-border bg-bg-tertiary p-3 text-sm"
    >
      {children}
    </div>
  )
}
