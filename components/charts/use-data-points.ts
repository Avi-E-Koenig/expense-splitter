'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'

/**
 * Keyboard, pointer and touch behaviour shared by every chart's marks.
 *
 * - One tab stop per chart (roving tabindex): Tab enters on the last-used
 *   mark, arrows move between marks, Home/End jump to the ends.
 * - The tooltip follows focus, hover and tap alike (WCAG 1.4.13):
 *   dismissible, as Escape hides it wherever focus is, without moving
 *   focus; hoverable, as the pointer can move from the mark onto the
 *   tooltip without it closing; persistent, as it stays until then.
 */
const HIDE_DELAY_MS = 150

export function useDataPoints(count: number) {
  const [active, setActive] = useState(0)
  // Hover and focus are tracked apart: hovering another mark shows its
  // tooltip over the focused one, and leaving it brings the focused one
  // back, unless Escape dismissed it.
  const [hovered, setHovered] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const refs = useRef<(HTMLElement | SVGElement | null)[]>([])
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const shown = hovered ?? (dismissed ? null : focused)

  const cancelHide = () => clearTimeout(hideTimer.current)
  // A short grace period lets the pointer cross the gap onto the tooltip.
  const hideSoon = (index: number) => {
    cancelHide()
    hideTimer.current = setTimeout(
      () => setHovered((h) => (h === index ? null : h)),
      HIDE_DELAY_MS,
    )
  }

  // Escape dismisses whatever tooltip shows, wherever focus is; the
  // focused mark's stays hidden until focus moves.
  useEffect(() => {
    if (shown === null) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      cancelHide()
      setHovered(null)
      setDismissed(true)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [shown])

  useEffect(() => () => clearTimeout(hideTimer.current), [])

  // A filter can shrink the series under the tab stop.
  const tabStop = Math.min(active, Math.max(0, count - 1))

  const move = useCallback(
    (to: number) => {
      const index = Math.max(0, Math.min(count - 1, to))
      setActive(index)
      refs.current[index]?.focus()
    },
    [count],
  )

  const props = (index: number) => ({
    ref: (el: HTMLElement | SVGElement | null) => {
      refs.current[index] = el
    },
    tabIndex: index === tabStop ? 0 : -1,
    onFocus: () => {
      // Focus takes the tooltip from a resting pointer (Tab entry included).
      cancelHide()
      setHovered(null)
      setActive(index)
      setFocused(index)
      setDismissed(false)
    },
    onBlur: () => {
      setFocused((f) => (f === index ? null : f))
      setDismissed(false)
    },
    // pointerenter fires for mouse, pen and a touch tap alike.
    onPointerEnter: () => {
      cancelHide()
      setHovered(index)
    },
    onPointerLeave: () => hideSoon(index),
    onKeyDown: (event: KeyboardEvent) => {
      const keys: Record<string, number> = {
        ArrowRight: index + 1,
        ArrowDown: index + 1,
        ArrowLeft: index - 1,
        ArrowUp: index - 1,
        Home: 0,
        End: count - 1,
      }
      if (!(event.key in keys)) return
      event.preventDefault()
      // Keyboard navigation takes over from a resting pointer: the tooltip
      // follows the newly focused mark, not the hovered one.
      cancelHide()
      setHovered(null)
      move(keys[event.key])
    },
  })

  // Spread on the tooltip: hovering it keeps it open.
  const tooltipProps = {
    onPointerEnter: cancelHide,
    onPointerLeave: () => {
      if (hovered !== null) hideSoon(hovered)
    },
  }

  return { props, tooltipProps, shown, focused }
}

/**
 * A callback ref and the element's width, kept current; `fallback` until it
 * is measured. A callback ref, not a RefObject: the measured element can
 * mount later (an empty chart that gets results) or be replaced, and each
 * one is observed in turn, the previous observer disconnected.
 */
export function useWidth(
  fallback: number,
): [(el: HTMLElement | null) => () => void, number] {
  const [width, setWidth] = useState(fallback)
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return () => {}
    const update = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return () => {}
    const observer = new ResizeObserver(update)
    observer.observe(el)
    // React 19 runs this when the element unmounts or the ref changes.
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}
