'use client'

import { X } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  countGuestChange,
  dismissNudge,
  GUEST_PROMPT,
  nudgeDue,
  onLedgerChange,
  readNudge,
  subscribeNudge,
} from '@/lib/guest/nudge'

/** The existing upgrade flow (#18 part A/B): email or Google. */
const SAVE_HREF = '/sign-up'
const SAVE_LABEL = 'Save your demo'

/**
 * Counts this guest's confirmed ledger writes (lib/guest/nudge.ts). Lives
 * in the groups layout, so it stays mounted while the guest moves between
 * groups, and only a guest's layout renders it.
 */
export function GuestChangeCounter({ userId }: { userId: string }) {
  useEffect(
    () => onLedgerChange(userId, (id) => countGuestChange(userId, id)),
    [userId],
  )
  return null
}

/** The quiet sidebar note (#18 part C): always there for a guest. */
export function GuestSidebarNote() {
  return (
    <aside
      aria-label="Guest account"
      className="mt-4 rounded-md border border-border-subtle p-3 text-sm text-text-secondary"
    >
      <p>{GUEST_PROMPT}</p>
      <Link
        href={SAVE_HREF}
        className="mt-1 inline-flex min-h-11 items-center font-semibold text-accent underline-offset-4 hover:underline"
      >
        {SAVE_LABEL}
      </Link>
    </aside>
  )
}

/**
 * The nudge (#18 part C): from the guest's third change in this browser
 * until they dismiss it, on every group page. It never takes focus. When
 * a change makes it appear, a polite live region (mounted from the start,
 * so it is heard) says so; a page that loads with it showing just has it.
 */
export function GuestNudge({ userId }: { userId: string }) {
  const due = useSyncExternalStore(
    (onChange) => subscribeNudge(userId, onChange),
    () => nudgeDue(readNudge(userId)),
    () => false,
  )
  const [announcement, setAnnouncement] = useState('')
  const region = useRef<HTMLElement>(null)

  // Announce only a change seen while mounted: not hydration, not a load.
  useEffect(() => {
    let last = nudgeDue(readNudge(userId))
    return subscribeNudge(userId, () => {
      const now = nudgeDue(readNudge(userId))
      if (now && !last) setAnnouncement(GUEST_PROMPT)
      if (!now) setAnnouncement('')
      last = now
    })
  }, [userId])

  const dismiss = () => {
    // The button is about to go: focus moves to the page heading instead
    // of falling to <body>.
    const heading = region.current
      ?.closest('main')
      ?.querySelector<HTMLElement>('h1')
    dismissNudge(userId)
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
  }

  return (
    <>
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
      {due && (
        <section
          ref={region}
          aria-label="Save your guest account"
          className="mt-4 flex items-start gap-3 rounded-lg border border-accent bg-accent-subtle p-4 text-sm"
        >
          <div className="min-w-0 flex-1">
            <p>{GUEST_PROMPT}</p>
            <Link
              href={SAVE_HREF}
              className="mt-1 inline-flex min-h-11 items-center font-semibold text-accent underline underline-offset-4"
            >
              {SAVE_LABEL}
            </Link>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss the reminder to save your demo"
            className="-m-1 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-bg-secondary hover:text-text-primary"
          >
            <X aria-hidden="true" className="size-5" />
          </button>
        </section>
      )}
    </>
  )
}
