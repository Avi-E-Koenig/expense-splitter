'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import type { FormEvent } from 'react'
import {
  DEFAULT_FILTERS,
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

/**
 * The dashboard's filters. A plain GET form, so it works without
 * JavaScript (the page then redirects to the canonical URL); with it, the
 * submit navigates client-side to the canonical URL directly and keeps
 * any other param (the open add-expense sheet).
 */
export function FilterForm({
  categories,
  members,
  filters,
  rangeError,
  clearHref,
}: {
  categories: readonly string[]
  members: readonly { id: string; name: string }[]
  filters: DashboardFilters
  rangeError: boolean
  /** The current URL without filters; null when none is active. */
  clearHref: string | null
}) {
  const router = useRouter()
  const pathname = usePathname()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = (key: string) => {
      const value = data.get(key)
      return typeof value === 'string' && value !== '' ? value : null
    }
    const member = text('member')
    const role = text('role') as MemberRole | null
    const next: DashboardFilters = {
      ...DEFAULT_FILTERS,
      category: text('category'),
      from: text('from'),
      to: text('to'),
      member,
      role: member && role ? role : 'any',
    }
    router.push(pathname + withFilters(window.location.search, next), {
      scroll: false,
    })
  }

  const dateError = rangeError
    ? { 'aria-invalid': true as const, 'aria-describedby': RANGE_ERROR_ID }
    : {}

  return (
    <form
      method="get"
      action={pathname}
      onSubmit={submit}
      aria-label="Filter expenses"
      className="space-y-4"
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
            defaultValue={filters.category ?? ''}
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
            defaultValue={filters.member ?? ''}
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
            defaultValue={filters.role}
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
              id="filter-from"
              name="from"
              type="date"
              className={input}
              defaultValue={filters.from ?? ''}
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
              defaultValue={filters.to ?? ''}
              {...dateError}
            />
          </div>
        </div>
      </div>
      {rangeError && (
        <p id={RANGE_ERROR_ID} className="text-sm text-error">
          The start date is after the end date, so no date filter is applied.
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
            className="inline-flex min-h-11 items-center rounded-md px-3 font-semibold text-accent underline-offset-4 hover:underline"
          >
            Clear filters
          </Link>
        )}
      </div>
    </form>
  )
}
