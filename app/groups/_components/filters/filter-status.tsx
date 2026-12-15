'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * What the filters matched, shown always and announced only when it
 * changes: on first load a screen reader reads the page itself, and a
 * live region that speaks on load talks over it. The region is rendered
 * empty from the start, so it is registered before its first update.
 */
export function FilterStatus({ message }: { message: string }) {
  const first = useRef(message)
  const [announced, setAnnounced] = useState('')

  useEffect(() => {
    if (message === first.current) return
    first.current = message
    // A filter change (client navigation): announce the new result.
    setAnnounced(message)
  }, [message])

  return (
    <>
      <p className="font-mono text-xs text-text-secondary">{message}</p>
      <p
        role="status"
        aria-live="polite"
        aria-label="Filter results"
        className="sr-only"
      >
        {announced}
      </p>
    </>
  )
}
