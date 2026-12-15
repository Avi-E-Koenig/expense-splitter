'use client'

import { useEffect, useId, useRef } from 'react'
import { ExpenseForm } from './expense-form'
import { useLedgerEdit } from '../edit/ledger-edit'
import { useSettleIfAny } from '../settle/settle-provider'
import { ADD_BUTTON_ID, useEntry } from './entry-provider'

/**
 * The form's container, open while the URL says ?add=expense.
 *
 * Not a modal (the spec rules modals out for routine adds): no focus trap,
 * no inert page. Below lg it slides up from the bottom; from lg it is a
 * side column the page lays out next to the dashboard (see the page's
 * grid), so it never covers anything there. On small screens it does
 * overlay the page's lower part, so while it is open the page reserves
 * that height twice over: as body padding (real room, so the page's last
 * controls can scroll above the sheet) and as scroll padding (so anything
 * focused behind it scrolls into view above it, WCAG 2.4.11).
 *
 * Opening focuses the amount; Esc or Close closes and returns focus to the
 * control that opened it (or the Add button).
 */
export function ExpenseSheet() {
  const e = useEntry()
  const titleId = useId()
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!e.isOpen) return
    ref.current?.querySelector<HTMLElement>('[data-field="amount"]')?.focus()
  }, [e.isOpen])

  useEffect(() => {
    if (!e.isOpen || !ref.current) return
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
  }, [e.isOpen])

  if (!e.isOpen) return null
  return (
    <section
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation()
          e.close()
        }
      }}
      className="fixed inset-x-0 bottom-0 z-20 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-surface p-4 shadow-lg lg:sticky lg:inset-x-auto lg:top-4 lg:bottom-auto lg:z-auto lg:max-h-[calc(100dvh-2rem)] lg:rounded-2xl lg:border lg:shadow-none"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-lg font-bold">
          Add an expense
        </h2>
        <button
          type="button"
          onClick={e.close}
          className="min-h-11 min-w-11 rounded-md px-3 font-semibold"
          aria-label="Close the add expense form"
        >
          Close
        </button>
      </div>
      <ExpenseForm />
    </section>
  )
}

/** The Add button: opens the form via the URL (Back closes it again). */
export function AddExpenseButton({
  id = ADD_BUTTON_ID,
  className = '',
  inertWhileOpen = false,
}: {
  id?: string
  className?: string
  /**
   * For a copy an open sheet covers (the sticky mobile one): out of the
   * tab order and the accessibility tree while any sheet (add expense,
   * record a payment, edit an expense) is open.
   */
  inertWhileOpen?: boolean
}) {
  const e = useEntry()
  // Any sheet covers it below lg: settle and edit (#11) too.
  const settleOpen = useSettleIfAny()?.isOpen ?? false
  const editOpen = Boolean(useLedgerEdit()?.editingId)
  return (
    <button
      id={id}
      inert={inertWhileOpen && (e.isOpen || settleOpen || editOpen)}
      type="button"
      aria-expanded={e.isOpen}
      onClick={(ev) => (e.isOpen ? e.close() : e.open(ev.currentTarget))}
      className={`min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary ${className}`}
    >
      Add expense
    </button>
  )
}
