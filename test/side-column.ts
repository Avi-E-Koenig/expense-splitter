import { act } from '@testing-library/react'
import { SIDE_COLUMN_QUERY } from '@/app/groups/_components/sheet-modal'

/**
 * window.matchMedia with the viewport either side of lg (`wide`: the
 * sheets' side column; otherwise they overlay the page). `resize` moves
 * it across and fires `change`, as a real resize would. Remove it again
 * with `Reflect.deleteProperty(window, 'matchMedia')`.
 */
export function mockSideColumn(wide: boolean) {
  const listeners = new Set<() => void>()
  let matches = wide
  window.matchMedia = ((query: string) => ({
    matches: query === SIDE_COLUMN_QUERY ? matches : false,
    media: query,
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  })) as unknown as typeof window.matchMedia
  return {
    resize(next: boolean) {
      matches = next
      act(() => listeners.forEach((listener) => listener()))
    },
  }
}

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'

/** Focusable controls outside `sheet` that aren't in an inert subtree. */
export function reachableOutside(sheet: HTMLElement): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !sheet.contains(el) && !el.closest('[inert]'),
  )
}

/** The live regions outside `sheet` that an inert ancestor would silence. */
export function silencedLiveRegions(sheet: HTMLElement): Element[] {
  return [...document.querySelectorAll('[aria-live]')].filter(
    (el) => !sheet.contains(el) && el.closest('[inert]'),
  )
}
