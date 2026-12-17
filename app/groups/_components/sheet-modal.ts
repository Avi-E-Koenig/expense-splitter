'use client'

import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'

/**
 * Tailwind's lg breakpoint (64rem). From here a sheet (add expense, record
 * a payment, edit an expense) is a side column beside the dashboard;
 * below it the sheet slides up over the page.
 */
export const SIDE_COLUMN_QUERY = '(min-width: 64rem)'

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia?.(SIDE_COLUMN_QUERY)
  media?.addEventListener?.('change', onChange)
  return () => media?.removeEventListener?.('change', onChange)
}

// Without matchMedia (a bare test DOM) the sheet counts as the side column.
const overlays = () =>
  window.matchMedia ? !window.matchMedia(SIDE_COLUMN_QUERY).matches : false

/** Whether an open sheet overlays the page (below lg): live on resize. */
export function useSheetOverlays(): boolean {
  // The server can't know the width: it renders the side column's
  // (non-modal) markup, and hydration corrects it.
  return useSyncExternalStore(subscribe, overlays, () => false)
}

/**
 * What stays out of the inert page: the sheets themselves, and the live
 * regions, which must keep announcing while a sheet is open (inert
 * content leaves the accessibility tree, live regions included).
 */
const KEEP =
  '[data-sheet], [aria-live], [role="status"], [role="alert"], [role="log"], next-route-announcer'
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'META'])

/**
 * The page around `sheet`, as the fewest elements that cover it: every
 * sibling of the sheet and of each of its ancestors up to <body>. A
 * sibling holding something in KEEP is split into its children instead.
 */
function pageAround(sheet: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  const visit = (el: Element) => {
    if (!(el instanceof HTMLElement) || SKIP.has(el.tagName)) return
    if (el.matches(KEEP)) return
    if (el.querySelector(KEEP)) {
      for (const child of el.children) visit(child)
      return
    }
    out.push(el)
  }
  for (
    let node: HTMLElement = sheet;
    node !== document.body && node.parentElement;
    node = node.parentElement
  ) {
    for (const sibling of node.parentElement.children) {
      if (sibling !== node) visit(sibling)
    }
  }
  return out
}

const TABBABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]'

/**
 * The sheet's Tab stops in order: shown, enabled, not tabindex=-1. Of a
 * radio group only the checked radio (or the first, with none checked) is
 * a stop, as the browser has it.
 */
function tabStops(sheet: HTMLElement): HTMLElement[] {
  const groups = new Set<string>()
  return [...sheet.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => {
    if (el.tabIndex < 0 || el.getClientRects().length === 0) return false
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
      const checked = sheet.querySelector<HTMLInputElement>(
        `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`,
      )
      if (checked ? checked !== el : groups.has(el.name)) return false
      groups.add(el.name)
    }
    return true
  })
}

// Counted, so two sheets mounted in one commit (#147) never release each
// other's page. An element already inert for its own reasons (the sticky
// mobile Add button) is left alone, then and on release.
const held = new Map<HTMLElement, number>()

function hold(el: HTMLElement) {
  const count = held.get(el)
  if (count !== undefined) held.set(el, count + 1)
  else if (!el.hasAttribute('inert')) {
    held.set(el, 1)
    el.setAttribute('inert', '')
  }
}

function release(el: HTMLElement) {
  const count = held.get(el)
  if (count === undefined) return
  if (count > 1) held.set(el, count - 1)
  else {
    held.delete(el)
    el.removeAttribute('inert')
  }
}

/**
 * A sheet's dialog behaviour. Below lg it overlays the page, so it is
 * modal: everything outside it is inert (out of the tab order, the pointer
 * and the accessibility tree), focus that was outside moves to the sheet,
 * and Tab wraps at its ends. From lg it is a side column beside the dashboard and stays
 * non-modal (the spec rules modals out for routine adds there). Returns
 * whether it is modal now, for aria-modal.
 *
 * A layout effect: the page is released before any passive effect runs,
 * so a provider's focus return after close finds its target focusable.
 */
export function useSheetModal(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
): boolean {
  const modal = useSheetOverlays() && open
  useLayoutEffect(() => {
    const sheet = ref.current
    if (!modal || !sheet) return
    let page = pageAround(sheet)
    page.forEach(hold)
    // Anything the page renders meanwhile (a notice, a streamed row) joins
    // the inert page. Changes inside the sheet can't change what's around it.
    const observer = new MutationObserver((records) => {
      if (records.every((r) => sheet.contains(r.target))) return
      const next = pageAround(sheet)
      next.forEach(hold)
      page.forEach(release)
      page = next
    })
    observer.observe(document.body, { childList: true, subtree: true })
    // Focus left behind (on the invoker, or anywhere after a resize below
    // lg) is lost once its element is inert: it moves to the sheet. On
    // opening, the sheet's own effect then focuses its first field.
    if (!sheet.contains(document.activeElement)) sheet.focus()
    // With the page inert, Tab past the sheet's last control would leave
    // the document for the browser's own UI: wrap instead.
    const wrap = (ev: KeyboardEvent) => {
      if (ev.key !== 'Tab' || ev.defaultPrevented) return
      const stops = tabStops(sheet)
      if (stops.length === 0) return
      const first = stops[0]
      const last = stops[stops.length - 1]
      const active = document.activeElement
      const target = ev.shiftKey
        ? active === first || active === sheet
          ? last
          : null
        : active === last
          ? first
          : null
      if (!target) return
      ev.preventDefault()
      target.focus()
    }
    sheet.addEventListener('keydown', wrap)
    return () => {
      sheet.removeEventListener('keydown', wrap)
      observer.disconnect()
      page.forEach(release)
    }
  }, [ref, modal])
  return modal
}
