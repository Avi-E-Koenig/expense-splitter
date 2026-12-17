'use client'

import { useRouter } from 'next/navigation'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { loadActivityAction } from '@/app/groups/[id]/activity-actions'
import {
  ACTIVITY_PAGE_SIZE,
  cursorOf,
  type ActivityTotals,
} from '@/lib/dashboard/activity-page'
import type { ActivityItem } from '@/lib/dashboard/rows'
import { ACTIVITY_HEADING_ID, LedgerEditProvider } from './edit/ledger-edit'

/**
 * The activity list's pages (#166, story 92). The server renders the
 * first page; "Load more" adds the next one (a keyset page after the last
 * row shown).
 *
 * The rows shown are only ever installed at the PAGE's revision, the one
 * its balances and summary are from:
 *
 * - more rows read at that revision are appended;
 * - more rows read at a newer one (the ledger changed in between) can't
 *   be joined to the ones shown, nor shown beside older balances: the page
 *   is refreshed, then every row through the new last one is read again
 *   at the page's new revision;
 * - when the page itself moves on (a write here, a refresh) while more
 *   than its first page is shown, the rows shown are read again the same
 *   way, so the list keeps its length and the user's place. Until then the
 *   list stays at its own revision, and the edit provider shows the
 *   balances that go with it (ledger-edit.tsx), never a mix.
 *
 * A re-read that comes back with fewer than a page of rows while more
 * remain (concurrent writes removed or moved the rows shown) falls back to
 * the server's first page, so "Load more" always has a row to follow.
 * A refresh that never reaches the revision waited for ends, after
 * REFRESH_WAIT_MS, in the failure state ("Load more" can be tried again).
 * Other filters start again from their first page; a read wanted under
 * the old ones is never started.
 */

type Status = 'idle' | 'loading' | 'error'

interface Pages {
  /** The rows to show, newest first, at `revision`. */
  items: ActivityItem[]
  hasMore: boolean
  /** The filtered list's counts at `revision` (the whole list, not the rows shown). */
  totals: ActivityTotals
  /** The ledger revision the rows are from. */
  revision: string
}

/** Where focus goes once a "Load more" has finished. */
export interface FocusRequest {
  /** The first row it added (kind:id), or null when it added none. */
  row: string | null
}

interface ActivityPagesApi extends Pages {
  status: Status
  loadMore: () => void
  /** What "Load more" last did, for the live region. */
  announcement: string
  /** Set when a "Load more" finishes; LoadMore moves focus and clears it. */
  focusRequest: FocusRequest | null
  focused: () => void
}

const Ctx = createContext<ActivityPagesApi | null>(null)

/** Null outside a group page (tests that render the list alone). */
export function useActivityPages(): ActivityPagesApi | null {
  return useContext(Ctx)
}

interface Loaded extends Pages {
  /** The filters these rows are for (the page's `search`). */
  search: string
}

/** A read of every row through `through`, to land at the page's revision. */
interface Want {
  through: ActivityItem
  /** "Load more"'s: the rows shown before it; null for a re-read after a refresh. */
  before: ActivityItem[] | null
  /** Waiting for the page to reach this revision (a refresh is on its way). */
  awaiting: bigint | null
  attempts: number
  /** The filters it is for: a read for other filters is never started. */
  search: string
}

/** Reads that keep landing on another revision give up after this many. */
const MAX_ATTEMPTS = 3

/** How long a read waits for the page's refresh to reach its revision. */
export const REFRESH_WAIT_MS = 10_000

export function ActivityPagesProvider({
  userId,
  groupId,
  search,
  first,
  hasMore,
  totals,
  ledgerRevision,
  children,
}: {
  userId: string
  groupId: string
  /** The active filters as a query string ("" for none). */
  search: string
  /** The server's first page, newest first. */
  first: ActivityItem[]
  hasMore: boolean
  totals: ActivityTotals
  ledgerRevision: string
  children: ReactNode
}) {
  // In a ref: the reads below must not restart when the router object does.
  const router = useRouter()
  const routerRef = useRef(router)
  useEffect(() => {
    routerRef.current = router
  }, [router])
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [want, setWant] = useState<Want | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [announcement, setAnnouncement] = useState('')
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)
  // Each request's number: an answer to an older one is dropped.
  const request = useRef(0)
  const current = loaded?.search === search ? loaded : null

  const serverPages: Pages = useMemo(
    () => ({ items: first, hasMore, totals, revision: ledgerRevision }),
    [first, hasMore, totals, ledgerRevision],
  )
  const pages: Pages = current ?? serverPages
  // The server's latest, for an answer that falls back to its first page.
  const latest = useRef(serverPages)
  useEffect(() => {
    latest.current = serverPages
  }, [serverPages])

  const announce = useCallback((text: string) => {
    // Cleared first: the same text twice is still announced.
    setAnnouncement('')
    requestAnimationFrame(() => setAnnouncement(text))
  }, [])

  /**
   * Show `next` (null: the server's first page). For a "Load more"
   * (`before`), say what it added and ask for focus on its first new row,
   * or, when it added none, on what remains.
   */
  const finish = useCallback(
    (next: Loaded | null, before: ActivityItem[] | null) => {
      setLoaded(next)
      setWant(null)
      setStatus('idle')
      if (!before) return
      const shown = next ?? latest.current
      const keys = new Set(before.map(keyOf))
      const added = shown.items.filter((item) => !keys.has(keyOf(item)))
      setFocusRequest({ row: added[0] ? keyOf(added[0]) : null })
      const total = shown.totals.expenses + shown.totals.settlements
      const showing = `Showing ${shown.items.length} of ${total}.`
      announce(
        added.length > 0
          ? `${added.length} more loaded. ${showing}`
          : `Nothing more to load. ${showing}`,
      )
    },
    [announce],
  )

  const fail = useCallback(
    (failed: Want) => {
      setWant(null)
      if (failed.before) {
        // "Load more" failed: the rows shown stay, and it can be tried again.
        setStatus('error')
        announce(LOAD_FAILED)
      } else {
        // The rows shown couldn't be read again: the server's first page,
        // rather than rows that don't match the balances.
        setLoaded(null)
        setStatus('idle')
      }
    },
    [announce],
  )

  // Other filters: start from their first page, and drop any answer for
  // the old ones.
  useEffect(() => {
    request.current++
    /* eslint-disable react-hooks/set-state-in-effect -- the filters are the URL's; their first page is the server's */
    setLoaded(null)
    setWant(null)
    setStatus('idle')
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [search])

  // The page moved on while more than its first page is shown: read the
  // rows shown again, at the page's new revision.
  useEffect(() => {
    if (!current || current.revision === ledgerRevision || want) return
    const last = current.items.at(-1)
    /* eslint-disable react-hooks/set-state-in-effect -- the server's data moved on */
    if (!last) setLoaded(null)
    else
      setWant({
        through: last,
        before: null,
        awaiting: null,
        attempts: 0,
        search: current.search,
      })
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [current, ledgerRevision, want])

  // A wanted read: once the page is at the revision it waits for, read
  // every row through `through`; install it only at the page's revision.
  useEffect(() => {
    if (!want) return
    // Wanted under other filters: theirs alone (the reset above drops it).
    if (want.search !== search) return
    const page = BigInt(ledgerRevision)
    if (want.awaiting !== null && page < want.awaiting) {
      // Waiting for the refresh. Bounded: one that never gets there ends
      // in the failure state, where "Load more" can be tried again.
      const timer = setTimeout(() => {
        request.current++
        fail(want)
      }, REFRESH_WAIT_MS)
      return () => clearTimeout(timer)
    }
    const token = ++request.current
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a read starts
    setStatus('loading')
    void loadActivityAction(userId, groupId, search, {
      through: cursorOf(want.through),
    })
      .catch(() => null)
      .then((outcome) => {
        if (token !== request.current) return
        if (outcome?.status !== 'ok') return fail(want)
        const at = BigInt(outcome.ledgerRevision)
        if (at !== page) {
          if (want.attempts + 1 >= MAX_ATTEMPTS) return fail(want)
          // Newer: refresh the balances and summary to it, then read
          // again. (Older can't be shown either: read again.)
          if (at > page) routerRef.current.refresh()
          setWant({
            ...want,
            awaiting: at > page ? at : null,
            attempts: want.attempts + 1,
          })
          return
        }
        if (outcome.hasMore && outcome.items.length < ACTIVITY_PAGE_SIZE) {
          // The rows shown went (deleted or moved past the cursor): a
          // fresh first page, so "Load more" has a row to follow.
          return finish(null, want.before)
        }
        finish(
          {
            search,
            items: outcome.items,
            hasMore: outcome.hasMore,
            totals: outcome.totals,
            revision: outcome.ledgerRevision,
          },
          want.before,
        )
      })
  }, [want, ledgerRevision, userId, groupId, search, finish, fail])

  const loadMore = useCallback(() => {
    if (status === 'loading' || want || !pages.hasMore) return
    const last = pages.items.at(-1)
    if (!last) return
    const before = pages.items
    const token = ++request.current
    setStatus('loading')
    void (async () => {
      const outcome = await loadActivityAction(userId, groupId, search, {
        after: cursorOf(last),
      }).catch(() => null)
      if (token !== request.current) return
      if (outcome?.status !== 'ok') {
        setStatus('error')
        announce(LOAD_FAILED)
        return
      }
      if (
        outcome.ledgerRevision === pages.revision &&
        pages.revision === ledgerRevision
      ) {
        finish(
          {
            search,
            items: [...before, ...outcome.items],
            hasMore: outcome.hasMore,
            totals: outcome.totals,
            revision: outcome.ledgerRevision,
          },
          before,
        )
        return
      }
      // The ledger changed since the rows shown were read: refresh the
      // page to it, then read every row through the new last one there.
      const at = BigInt(outcome.ledgerRevision)
      const newer = at > BigInt(ledgerRevision)
      if (newer) routerRef.current.refresh()
      setWant({
        through: outcome.items.at(-1) ?? last,
        before,
        awaiting: newer ? at : null,
        attempts: 0,
        search,
      })
    })()
  }, [
    status,
    want,
    pages,
    userId,
    groupId,
    search,
    ledgerRevision,
    finish,
    announce,
  ])

  const focused = useCallback(() => setFocusRequest(null), [])
  const api = useMemo<ActivityPagesApi>(
    () => ({ ...pages, status, loadMore, announcement, focusRequest, focused }),
    [pages, status, loadMore, announcement, focusRequest, focused],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export const LOAD_FAILED = "Couldn't load more activity. Try again."

const keyOf = (item: ActivityItem) => `${item.kind}:${item.id}`

/**
 * Below the list: how much of it is shown, and "Load more" while there is
 * more. The live region stays mounted (an empty one is still exposed).
 * After a load, focus moves to the first row added, so the next Tab
 * continues through the new rows; with none added, to the button if it is
 * still there, else to the Activity heading.
 */
export function LoadMore({
  shown,
  total,
}: {
  /** Rows the list shows now (through the overlay). */
  shown: number
  /** Rows the filtered list holds (through the overlay). */
  total: number
}) {
  const pages = useActivityPages()
  const button = useRef<HTMLButtonElement>(null)
  const request = pages?.focusRequest ?? null
  const focused = pages?.focused
  useEffect(() => {
    if (!request || !focused) return
    focused()
    const row = request.row
      ? document.querySelector(`[data-row="${CSS.escape(request.row)}"]`)
      : null
    const target =
      row?.querySelector<HTMLElement>('[data-row-focus]') ??
      row?.querySelector<HTMLElement>('button, a[href]') ??
      button.current ??
      document.getElementById(ACTIVITY_HEADING_ID)
    target?.focus()
  }, [request, focused])
  if (!pages) return null
  const loading = pages.status === 'loading'
  // Only the live region (sr-only) when there is nothing to show: no
  // margin then, so a list that fits on one page is as tall as before.
  const visible = pages.hasMore || pages.status === 'error'
  return (
    <div
      className={`flex flex-col items-center gap-2 text-sm ${visible ? 'mt-3' : ''}`}
    >
      {pages.hasMore && (
        <>
          <p className="font-mono text-xs text-text-secondary">
            Showing {shown} of {total}
          </p>
          <button
            ref={button}
            type="button"
            onClick={pages.loadMore}
            aria-disabled={loading || undefined}
            className="min-h-11 rounded-md border border-border bg-surface px-4 font-semibold hover:bg-bg-secondary aria-disabled:cursor-wait aria-disabled:text-text-secondary"
          >
            {loading ? 'Loading…' : 'Load more'}
          </button>
        </>
      )}
      {/* Announced by the live region below; shown here too. */}
      {pages.status === 'error' && <p className="text-error">{LOAD_FAILED}</p>}
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {pages.announcement}
      </p>
    </div>
  )
}

/**
 * The edit provider over the rows the list has loaded, at their revision
 * (the balances' snapshot is the page's).
 */
export function PagedLedgerEdit(
  props: Omit<
    ComponentProps<typeof LedgerEditProvider>,
    'activity' | 'listRevision'
  >,
) {
  const pages = useActivityPages()
  return (
    <LedgerEditProvider
      {...props}
      activity={pages?.items ?? NO_ROWS}
      listRevision={pages?.revision ?? props.ledgerRevision}
    />
  )
}

const NO_ROWS: ActivityItem[] = []

/**
 * For the add and settle forms' pending rows: which rows the list shows
 * and at what revision. A saved row's pending entry leaves once the LIST
 * has it (by id, or by revision), not just the page: a list reloading
 * its pages after a write must not leave a gap. Outside the provider,
 * the server's values as given.
 */
export function useListed(
  kind: ActivityItem['kind'],
  knownIds: readonly string[],
  ledgerRevision: string,
): { ids: readonly string[]; revision: string } {
  const pages = useActivityPages()
  const items = pages?.items
  const ids = useMemo(
    () =>
      items
        ? items.filter((item) => item.kind === kind).map((item) => item.id)
        : knownIds,
    [items, kind, knownIds],
  )
  return { ids, revision: pages?.revision ?? ledgerRevision }
}
