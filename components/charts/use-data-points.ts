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
  const [shown, setShown] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const refs = useRef<(HTMLElement | SVGElement | null)[]>([])
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const cancelHide = () => clearTimeout(hideTimer.current)
  // A short grace period lets the pointer cross the gap onto the tooltip.
  const hideSoon = (index: number) => {
    cancelHide()
    hideTimer.current = setTimeout(
      () =>
        setShown((s) =>
          s === index && document.activeElement !== refs.current[index]
            ? null
            : s,
        ),
      HIDE_DELAY_MS,
    )
  }

  // Escape dismisses a hover tooltip too, when no mark has focus.
  useEffect(() => {
    if (shown === null) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setShown(null)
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
      setActive(index)
      setFocused(index)
      setShown(index)
    },
    onBlur: () => {
      setFocused((f) => (f === index ? null : f))
      setShown((s) => (s === index ? null : s))
    },
    // pointerenter fires for mouse, pen and a touch tap alike.
    onPointerEnter: () => {
      cancelHide()
      setShown(index)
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
      move(keys[event.key])
    },
  })

  // Spread on the tooltip: hovering it keeps it open.
  const tooltipProps = {
    onPointerEnter: cancelHide,
    onPointerLeave: () => {
      if (shown !== null) hideSoon(shown)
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
