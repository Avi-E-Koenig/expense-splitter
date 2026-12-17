'use client'

import { useEffect, useSyncExternalStore } from 'react'
import {
  formatDay,
  formatFullDay,
  localToday,
  relativeDay,
} from '@/lib/dashboard/present'

/**
 * When the viewer's day can change: the tab coming back into view (timers
 * may not run while it is hidden) and the next local midnight, so a tab
 * left open and visible overnight still moves "Today" to "Yesterday". One
 * timer for every row, rescheduled after each midnight.
 */
const dayListeners = new Set<() => void>()
let midnight: ReturnType<typeof setTimeout> | undefined

function notifyDay() {
  for (const listener of dayListeners) listener()
}

function scheduleMidnight() {
  clearTimeout(midnight)
  const now = new Date()
  // The Date constructor handles month ends and DST: the next local 00:00.
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  midnight = setTimeout(
    () => {
      notifyDay()
      scheduleMidnight()
    },
    // A little after, so a timer that fires early still lands on the new
    // day; an early one would only reschedule for the same midnight.
    next.getTime() - now.getTime() + 50,
  )
}

function onVisibility() {
  if (document.visibilityState !== 'visible') return
  notifyDay()
  scheduleMidnight()
}

function subscribeDay(onChange: () => void) {
  if (dayListeners.size === 0) {
    document.addEventListener('visibilitychange', onVisibility)
    scheduleMidnight()
  }
  dayListeners.add(onChange)
  return () => {
    dayListeners.delete(onChange)
    if (dayListeners.size === 0) {
      document.removeEventListener('visibilitychange', onVisibility)
      clearTimeout(midnight)
    }
  }
}

/**
 * The viewer's calendar date, or null on the server and during hydration:
 * the server can't know the viewer's time zone, so the HTML (and the
 * first client render) has no "today" and the page stays static.
 */
function useViewerToday(): string | null {
  return useSyncExternalStore(
    subscribeDay,
    () => localToday(),
    () => null,
  )
}

/** The class a row puts on its focus target (or a wrapper around its
 * buttons) so keyboard focus on the row shows the full date. */
export const DAY_HOST = 'group/dayhost'

/** Room kept between the full date and the edge of what clips it. */
const EDGE = 4

/** The box the full date must stay inside: the nearest ancestor that
 * clips (the activity list), within the viewport. */
function visibleBounds(el: Element) {
  let left = 0
  let top = 0
  let right = document.documentElement.clientWidth
  for (let a = el.parentElement; a; a = a.parentElement) {
    const style = getComputedStyle(a)
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      const box = a.getBoundingClientRect()
      left = Math.max(left, box.left)
      top = Math.max(top, box.top)
      right = Math.min(right, box.right)
      break
    }
  }
  return { left, top, right }
}

/**
 * Keeps a shown full date inside the visible bounds: no wider than them,
 * moved left from its date when it would pass the right edge, and below
 * the date instead of above when it would pass the top.
 */
function place(tip: HTMLElement) {
  tip.style.left = ''
  tip.style.maxWidth = ''
  delete tip.dataset.below
  if (tip.getBoundingClientRect().width === 0) return // not shown
  const date = tip.parentElement!.getBoundingClientRect()
  const bounds = visibleBounds(tip)
  tip.style.maxWidth = `${Math.max(0, bounds.right - bounds.left - 2 * EDGE)}px`
  const box = tip.getBoundingClientRect()
  const end = Math.min(date.left + box.width, bounds.right - EDGE)
  const left = Math.max(end - box.width, bounds.left + EDGE)
  tip.style.left = `${left - date.left}px`
  if (box.top < bounds.top) tip.dataset.below = ''
}

/** Places the full dates a hover or a focus just showed. */
function placeWithin(target: EventTarget | null, selector: string) {
  if (!(target instanceof Element)) return
  const host = target.closest(selector)
  if (!host) return
  for (const tip of host.querySelectorAll<HTMLElement>('[data-full-day]')) {
    place(tip)
  }
}

/**
 * WCAG 1.4.13: the full date covers the line under it, so Escape hides it
 * without moving focus or the pointer. It comes back on the next focus
 * or hover change. One set of listeners for every row (counted mounts),
 * which also places each full date as it appears.
 */
const DISMISSED = 'dayTipsDismissed'
let tipRows = 0
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') document.documentElement.dataset[DISMISSED] = ''
}
function onFocus(e: FocusEvent) {
  delete document.documentElement.dataset[DISMISSED]
  placeWithin(e.target, `.${CSS.escape(DAY_HOST)}`)
}
function onPointer(e: PointerEvent) {
  delete document.documentElement.dataset[DISMISSED]
  placeWithin(e.target, 'time[data-relative-day]')
}
function useDayTips() {
  useEffect(() => {
    if (tipRows++ === 0) {
      document.addEventListener('keydown', onKey)
      document.addEventListener('focusin', onFocus)
      document.addEventListener('pointerover', onPointer)
    }
    return () => {
      if (--tipRows === 0) {
        document.removeEventListener('keydown', onKey)
        document.removeEventListener('focusin', onFocus)
        document.removeEventListener('pointerover', onPointer)
        delete document.documentElement.dataset[DISMISSED]
      }
    }
  }, [])
}

/**
 * A row's date (#88): "Today" / "Yesterday" in the viewer's own day, the
 * short date otherwise, with the full date on hover, on keyboard focus of
 * the row, and to screen readers.
 *
 * The short date always takes its place in the grid (invisible under a
 * relative label), so the swap after mount never changes the cell's width:
 * no layout shift for the badges after it.
 *
 * The full date's wrapper reaches the date with transparent padding (no
 * margin gap), so the pointer can move onto it without leaving the hover
 * (1.4.13 hoverable).
 */
export function RelativeDay({ day }: { day: string }) {
  const today = useViewerToday()
  useDayTips()
  const relative = today ? relativeDay(day, today) : null
  const full = formatFullDay(day)
  return (
    <time
      dateTime={day}
      data-relative-day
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
        className="absolute bottom-full left-0 z-10 hidden w-max pb-1 group-hover/day:block group-focus-visible/dayhost:block group-has-[:focus-visible]/dayhost:block in-data-day-tips-dismissed:hidden! data-below:top-full data-below:bottom-auto data-below:pt-1 data-below:pb-0"
      >
        <span className="block rounded-sm bg-text-primary px-1.5 py-0.5 font-sans text-xs text-bg-primary shadow">
          {full}
        </span>
      </span>
    </time>
  )
}
