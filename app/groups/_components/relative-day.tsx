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

/** Room kept between the full date and the edge of the viewport. */
const EDGE = 4

/** The full dates on screen now, kept placed while they stay shown. */
const shownTips = new Set<HTMLElement>()

function isShown(tip: HTMLElement) {
  return tip.isConnected && getComputedStyle(tip).display !== 'none'
}

/**
 * Places a shown full date (position: fixed, so no ancestor's overflow
 * clips it) whole inside the viewport: no wider than it, from its date's
 * left edge or moved left as far as needed, above the date when it fits,
 * else below; when neither fits, on the side with more room, kept on
 * screen. The wrapper's padding reaches the date, so there is no gap for
 * the pointer to cross (1.4.13 hoverable).
 */
function place(tip: HTMLElement) {
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  tip.style.maxWidth = `${Math.max(0, vw - 2 * EDGE)}px`
  const date = tip.parentElement!.getBoundingClientRect()
  // Its date scrolled out of view (focus can stay on the row): hidden
  // (visibility, so it stays tracked) rather than pinned to the edge over
  // other content; shown again when the date comes back.
  if (
    date.bottom <= 0 ||
    date.top >= vh ||
    date.right <= 0 ||
    date.left >= vw
  ) {
    tip.dataset.offscreen = ''
    return
  }
  delete tip.dataset.offscreen
  const { width, height } = tip.getBoundingClientRect()
  const left = Math.max(EDGE, Math.min(date.left, vw - EDGE - width))
  let below: boolean
  let top: number
  if (date.top - height >= EDGE) {
    below = false
    top = date.top - height
  } else if (date.bottom + height <= vh - EDGE) {
    below = true
    top = date.bottom
  } else {
    below = vh - date.bottom > date.top
    top = below ? date.bottom : date.top - height
    top = Math.max(EDGE, Math.min(top, vh - EDGE - height))
  }
  if (below) tip.dataset.below = ''
  else delete tip.dataset.below
  tip.style.left = `${left}px`
  tip.style.top = `${top}px`
}

/** Re-places every shown full date (resize, scroll); forgets hidden ones
 * and stops listening once none is shown. */
function replace() {
  for (const tip of shownTips) {
    if (isShown(tip)) place(tip)
    else shownTips.delete(tip)
  }
  if (shownTips.size === 0) stopFollowing()
}

let following = false
function startFollowing() {
  if (following) return
  following = true
  window.addEventListener('resize', replace)
  // Capture: a scroll in any scroller moves the date.
  document.addEventListener('scroll', replace, { capture: true, passive: true })
}
function stopFollowing() {
  if (!following) return
  following = false
  window.removeEventListener('resize', replace)
  document.removeEventListener('scroll', replace, { capture: true })
}

/**
 * Places the full dates a hover or a focus just showed, and follows them.
 * That trigger also undoes an Escape on them (only theirs: 1.4.13 brings
 * content back on its own trigger, not on any pointer movement).
 */
function showWithin(host: Element) {
  for (const tip of host.querySelectorAll<HTMLElement>('[data-full-day]')) {
    delete tip.dataset.dismissed
    if (!isShown(tip)) continue
    place(tip)
    shownTips.add(tip)
  }
  if (shownTips.size > 0) startFollowing()
}

/** After a hover, a focus or Escape ends: drop what is no longer shown. */
function pruneSoon() {
  if (shownTips.size > 0) requestAnimationFrame(replace)
}

/**
 * WCAG 1.4.13: the full date covers the line under it, so Escape hides
 * the ones shown (dismissible) without moving focus or the pointer. Each
 * comes back on its own trigger: the pointer entering its date, or focus
 * coming to its row. One set of listeners for every row (counted mounts).
 */
let tipRows = 0
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  for (const tip of shownTips) {
    // Only what is on screen: one tracked while its date is out of view
    // wasn't seen, so it comes back with its date.
    if (!('offscreen' in tip.dataset)) tip.dataset.dismissed = ''
  }
  pruneSoon()
}
function onFocus(e: FocusEvent) {
  if (!(e.target instanceof Element)) return
  const host = e.target.closest(`.${CSS.escape(DAY_HOST)}`)
  if (host) showWithin(host)
}
function onPointer(e: PointerEvent) {
  if (!(e.target instanceof Element)) return
  const time = e.target.closest('time[data-relative-day]')
  // Entering the date, not moving between its own parts.
  if (
    !time ||
    (e.relatedTarget instanceof Node && time.contains(e.relatedTarget))
  )
    return
  showWithin(time)
}
function useDayTips() {
  useEffect(() => {
    if (tipRows++ === 0) {
      document.addEventListener('keydown', onKey)
      document.addEventListener('focusin', onFocus)
      document.addEventListener('pointerover', onPointer)
      document.addEventListener('focusout', pruneSoon)
      document.addEventListener('pointerout', pruneSoon)
    }
    return () => {
      if (--tipRows === 0) {
        document.removeEventListener('keydown', onKey)
        document.removeEventListener('focusin', onFocus)
        document.removeEventListener('pointerover', onPointer)
        document.removeEventListener('focusout', pruneSoon)
        document.removeEventListener('pointerout', pruneSoon)
        shownTips.clear()
        stopFollowing()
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
        className="fixed top-0 left-0 z-50 hidden w-max pb-1 group-hover/day:block group-focus-visible/dayhost:block group-has-[:focus-visible]/dayhost:block data-below:pt-1 data-below:pb-0 data-dismissed:hidden! data-offscreen:invisible"
      >
        <span className="block rounded-sm bg-text-primary px-1.5 py-0.5 font-sans text-xs text-bg-primary shadow">
          {full}
        </span>
      </span>
    </time>
  )
}
