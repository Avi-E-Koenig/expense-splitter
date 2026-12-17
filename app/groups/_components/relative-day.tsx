'use client'

import { useEffect, useSyncExternalStore } from 'react'
import {
  formatDay,
  formatFullDay,
  localToday,
  relativeDay,
} from '@/lib/dashboard/present'

function subscribe(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

/**
 * The viewer's calendar date, or null on the server and during hydration:
 * the server can't know the viewer's time zone, so the HTML (and the
 * first client render) has no "today" and the page stays static. Read
 * again when the tab comes back into view, like useLocalToday, so a page
 * left open overnight moves "Today" to "Yesterday".
 */
function useViewerToday(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => localToday(),
    () => null,
  )
}

/**
 * WCAG 1.4.13: the full date covers the line under it, so Escape hides it
 * without moving focus or the pointer. It comes back on the next focus
 * or hover change. One listener for every row (counted mounts).
 */
const DISMISSED = 'dayTipsDismissed'
let listeners = 0
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') document.documentElement.dataset[DISMISSED] = ''
}
function onMove() {
  delete document.documentElement.dataset[DISMISSED]
}
function useEscapeDismiss() {
  useEffect(() => {
    if (listeners++ === 0) {
      document.addEventListener('keydown', onKey)
      document.addEventListener('focusin', onMove)
      document.addEventListener('pointerover', onMove)
    }
    return () => {
      if (--listeners === 0) {
        document.removeEventListener('keydown', onKey)
        document.removeEventListener('focusin', onMove)
        document.removeEventListener('pointerover', onMove)
        onMove()
      }
    }
  }, [])
}

/** The class a row puts on its focus target (or a wrapper around its
 * buttons) so keyboard focus on the row shows the full date. */
export const DAY_HOST = 'group/dayhost'

/**
 * A row's date (#88): "Today" / "Yesterday" in the viewer's own day, the
 * short date otherwise, with the full date on hover, on keyboard focus of
 * the row, and to screen readers.
 *
 * The short date always takes its place in the grid (invisible under a
 * relative label), so the swap after mount never changes the cell's width:
 * no layout shift for the badges after it.
 */
export function RelativeDay({ day }: { day: string }) {
  const today = useViewerToday()
  useEscapeDismiss()
  const relative = today ? relativeDay(day, today) : null
  const full = formatFullDay(day)
  return (
    <time
      dateTime={day}
      className="group/day relative inline-grid font-mono text-xs text-text-secondary"
    >
      <span
        aria-hidden="true"
        className={`[grid-area:1/1] ${relative ? 'invisible' : ''}`}
      >
        {formatDay(day)}
      </span>
      {relative && (
        <span aria-hidden="true" className="[grid-area:1/1]">
          {relative}
        </span>
      )}
      <span className="sr-only">
        {relative ? `${relative}, ${full}` : full}
      </span>
      <span
        aria-hidden="true"
        data-full-day
        className="absolute bottom-full left-0 z-10 mb-1 hidden w-max max-w-[70vw] rounded-sm bg-text-primary px-1.5 py-0.5 font-sans text-xs text-bg-primary shadow group-hover/day:block group-focus-visible/dayhost:block group-has-[:focus-visible]/dayhost:block in-data-day-tips-dismissed:hidden!"
      >
        {full}
      </span>
    </time>
  )
}
