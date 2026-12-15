'use client'

import { X } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  DEFAULT_FILTERS,
  filtersToSearch,
  MEMBER_ROLES,
  withFilters,
  type DashboardFilters,
  type MemberRole,
} from '@/lib/dashboard/filters'

const input =
  'min-h-11 w-full rounded-md border border-border bg-surface px-3 text-text-primary aria-invalid:border-error'
const label = 'text-sm font-semibold'

const ROLE_LABEL: Record<MemberRole, string> = {
  any: 'Paid or shared',
  payer: 'Paid',
  participant: 'Shared',
}

export const RANGE_ERROR_ID = 'filter-range-error'

type Fields = Record<'category' | 'from' | 'to' | 'member' | 'role', string>

const fieldsOf = (f: DashboardFilters): Fields => ({
  category: f.category ?? '',
  from: f.from ?? '',
  to: f.to ?? '',
  member: f.member ?? '',
  role: f.role,
})

export interface Chip {
  key: string
  label: string
  href: string
}

/**
 * The dashboard's filters: the form, a removable chip per active filter,
 * and the result line. The URL is the only state; the form is controlled
 * and re-synced from it, never remounted, so focus survives a filter
 * change:
 * - Apply keeps focus (or, for an inverted range, the From field gets it);
 * - removing a chip or clearing, which takes the focused link away, moves
 *   focus to the result line, which then reads the new result.
 * The live region speaks only when the result changes, never on load.
 */
export function FilterPanel({
  categories,
  members,
  filters,
  rangeError,
  chips,
  clearHref,
  message,
}: {
  categories: readonly string[]
  members: readonly { id: string; name: string }[]
  filters: DashboardFilters
  rangeError: boolean
  chips: readonly Chip[]
  /** The current URL without filters; null when none is active. */
  clearHref: string | null
  message: string
}) {
  const router = useRouter()
  const pathname = usePathname()
  const fromRef = useRef<HTMLInputElement>(null)
  const resultRef = useRef<HTMLParagraphElement>(null)
  const pending = useRef<'submit' | 'link' | null>(null)

  // The fields follow the URL: re-synced when it changes (a chip, Clear,
  // Back), without a remount.
  const urlKey = `${filtersToSearch(filters)}|${rangeError}`
  const [syncedKey, setSyncedKey] = useState(urlKey)
  const [fields, setFields] = useState(() => fieldsOf(filters))
  // The disclosure opens with a filter and never closes by itself: an
  // Apply that clears every filter would otherwise fold it around the
  // focused button. Only the summary (the user) closes it.
  const active = clearHref !== null || rangeError
  const [open, setOpen] = useState(active)
  if (syncedKey !== urlKey) {
    setSyncedKey(urlKey)
    setFields(fieldsOf(filters))
    if (active) setOpen(true)
  }

  const [announced, setAnnounced] = useState('')
  const lastMessage = useRef(message)

  useEffect(() => {
    const cause = pending.current
    pending.current = null
    if (cause === 'submit' && rangeError) fromRef.current?.focus()
    else if (cause === 'link') resultRef.current?.focus()
  }, [urlKey, rangeError])

  useEffect(() => {
    if (message === lastMessage.current) return
    lastMessage.current = message
    // Focus already reads the result line after a chip or Clear.
    if (document.activeElement !== resultRef.current) setAnnounced(message)
    else setAnnounced('')
  }, [message])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = (value: string) => (value === '' ? null : value)
    const member = text(fields.member)
    const next: DashboardFilters = {
      ...DEFAULT_FILTERS,
      category: text(fields.category),
      from: text(fields.from),
      to: text(fields.to),
      member,
      role: member ? (fields.role as MemberRole) : 'any',
    }
    pending.current = 'submit'
    router.push(pathname + withFilters(window.location.search, next), {
      scroll: false,
    })
  }

  const set = (key: keyof Fields) => (event: { target: { value: string } }) =>
    setFields((f) => ({ ...f, [key]: event.target.value }))

  const dateError = rangeError
    ? { 'aria-invalid': true as const, 'aria-describedby': RANGE_ERROR_ID }
    : {}

  return (
    <div className="space-y-2">
      <details
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
        className="rounded-xl border border-border bg-surface px-4 py-3"
      >
        <summary className="min-h-11 cursor-pointer content-center font-semibold">
          Filter expenses
        </summary>
        <form
          method="get"
          action={pathname}
          onSubmit={submit}
          aria-label="Filter expenses"
          className="space-y-4 pt-3"
        >
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="filter-category" className={label}>
                Category
              </label>
              <select
                id="filter-category"
                name="category"
                className={input}
                value={fields.category}
                onChange={set('category')}
              >
                <option value="">All categories</option>
                {categories.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="filter-member" className={label}>
                Member
              </label>
              <select
                id="filter-member"
                name="member"
                className={input}
                value={fields.member}
                onChange={set('member')}
              >
                <option value="">Everyone</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="filter-role" className={label}>
                Member&rsquo;s part
              </label>
              <select
                id="filter-role"
                name="role"
                className={input}
                value={fields.role}
                onChange={set('role')}
                aria-describedby="filter-role-hint"
              >
                {MEMBER_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABEL[role]}
                  </option>
                ))}
              </select>
              <p id="filter-role-hint" className="text-xs text-text-secondary">
                Applies when a member is chosen.
              </p>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 min-[24em]:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="filter-from" className={label}>
                  From
                </label>
                <input
                  ref={fromRef}
                  id="filter-from"
                  name="from"
                  type="date"
                  className={input}
                  value={fields.from}
                  onChange={set('from')}
                  {...dateError}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="filter-to" className={label}>
                  To
                </label>
                <input
                  id="filter-to"
                  name="to"
                  type="date"
                  className={input}
                  value={fields.to}
                  onChange={set('to')}
                  {...dateError}
                />
              </div>
            </div>
          </div>
          {rangeError && (
            <p id={RANGE_ERROR_ID} className="text-sm text-error">
              The start date is after the end date, so no date filter is
              applied.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              className="min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover dark:text-bg-primary"
            >
              Apply filters
            </button>
            {clearHref !== null && (
              <Link
                href={clearHref}
                scroll={false}
                onClick={() => (pending.current = 'link')}
                className="inline-flex min-h-11 items-center rounded-md px-3 font-semibold text-accent underline-offset-4 hover:underline"
              >
                Clear filters
              </Link>
            )}
          </div>
        </form>
      </details>
      {chips.length > 0 && (
        <ul aria-label="Active filters" className="flex flex-wrap gap-2">
          {chips.map((chip) => (
            <li key={chip.key} className="min-w-0">
              <Link
                href={chip.href}
                scroll={false}
                onClick={() => (pending.current = 'link')}
                aria-label={`Remove ${chip.label}`}
                className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-sm hover:border-accent"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {chip.label}
                </span>
                <X aria-hidden="true" className="size-4 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p
        ref={resultRef}
        tabIndex={-1}
        className="font-mono text-xs text-text-secondary"
      >
        {message}
      </p>
      <p
        role="status"
        aria-live="polite"
        aria-label="Filter results"
        className="sr-only"
      >
        {announced}
      </p>
    </div>
  )
}
