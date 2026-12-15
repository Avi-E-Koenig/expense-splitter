'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'

/**
 * Keyboard, pointer and touch behaviour shared by every chart's marks.
 *
 * - One tab stop per chart (roving tabindex): Tab enters on the last-used
 *   mark, arrows move between marks, Home/End jump to the ends.
 * - The tooltip follows focus, hover and tap alike, and Escape hides it
 *   without moving focus (WCAG 1.4.13: dismissible).
 */
export function useDataPoints(count: number) {
  const [active, setActive] = useState(0)
  const [shown, setShown] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const refs = useRef<(SVGElement | null)[]>([])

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
    ref: (el: SVGElement | null) => {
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
    onPointerEnter: () => setShown(index),
    onPointerLeave: () =>
      setShown((s) =>
        s === index && document.activeElement !== refs.current[index]
          ? null
          : s,
      ),
    onKeyDown: (event: KeyboardEvent) => {
      const keys: Record<string, number> = {
        ArrowRight: index + 1,
        ArrowDown: index + 1,
        ArrowLeft: index - 1,
        ArrowUp: index - 1,
        Home: 0,
        End: count - 1,
      }
      if (event.key === 'Escape') {
        setShown(null)
        return
      }
      if (!(event.key in keys)) return
      event.preventDefault()
      move(keys[event.key])
    },
  })

  return { props, shown, focused }
}

/** The element's width, kept current; `fallback` until it is measured. */
export function useWidth(
  ref: RefObject<HTMLElement | null>,
  fallback: number,
): number {
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}
