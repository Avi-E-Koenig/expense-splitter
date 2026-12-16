'use client'

import { useEffect, type RefObject } from 'react'

/**
 * A bottom sheet (add expense, record a payment, edit an expense) overlays
 * the page's lower part below lg. While it is open the page reserves that
 * height twice over: as body padding (real room, so the page's last
 * controls can scroll above the sheet) and as scroll padding (so anything
 * focused behind it scrolls into view above it, WCAG 2.4.11). From lg the
 * sheets are a side column: nothing is reserved.
 */
export function useSheetRoom(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
): void {
  useEffect(() => {
    if (!open || !ref.current) return
    const root = document.documentElement
    const body = document.body
    const sync = () => {
      const small =
        window.matchMedia?.('(max-width: 63.999rem)').matches ?? false
      const height = small ? `${ref.current?.offsetHeight ?? 0}px` : ''
      root.style.scrollPaddingBottom = height
      body.style.paddingBottom = height
    }
    sync()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    observer?.observe(ref.current)
    return () => {
      observer?.disconnect()
      root.style.scrollPaddingBottom = ''
      body.style.paddingBottom = ''
    }
  }, [ref, open])
}
