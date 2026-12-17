'use client'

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
import { cursorOf, type ActivityTotals } from '@/lib/dashboard/activity-page'
import type { ActivityItem } from '@/lib/dashboard/rows'
import { ACTIVITY_HEADING_ID, LedgerEditProvider } from './edit/ledger-edit'

/**
 * The activity list's pages (#166, story 92). The server renders the
 * first page; "Load more" adds the next one (a keyset page after the last
 * row shown). Everything the list shows comes from one ledger revision:
 *
 * - more rows read at the same revision are appended;
 * - more rows read at another (the ledger changed in between) can't be
 *   joined to the ones shown, so every row through the new last one is
 *   read again, in one read;
 * - when the page itself moves on (a write here, router.refresh) while
 *   more than the first page is shown, the rows shown are read again the
 *   same way, so the list keeps its length and the user's place. Until
 *   that read lands the list stays as it was, at its own revision, which
 *   the overlay and the pending rows wait for (`revision`).
 *
 * Other filters start again from their first page.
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

interface ActivityPagesApi extends Pages {
  status: Status
  loadMore: () => void
  /** What "Load more" last did, for the live region. */
  announcement: string
  /** Set by loadMore: the row (kind:id) to focus once it renders. */
  focusRow: string | null
  /** LoadMore has moved focus there. */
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
  /** The page revision they were last read against. */
  base: string
}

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
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [announcement, setAnnouncement] = useState('')
  const [focusRow, setFocusRow] = useState<string | null>(null)
  // Each request's number: an answer to an older one is dropped.
  const request = useRef(0)
  const current = loaded?.search === search ? loaded : null

  const pages: Pages = useMemo(
    () =>
      current ?? { items: first, hasMore, totals, revision: ledgerRevision },
    [current, first, hasMore, totals, ledgerRevision],
  )

  const announce = useCallback((text: string) => {
    // Cleared first: the same text twice is still announced.
    setAnnouncement('')
    requestAnimationFrame(() => setAnnouncement(text))
  }, [])

  // Other filters: start from their first page, and drop any answer for
  // the old ones.
  useEffect(() => {
    request.current++
    /* eslint-disable react-hooks/set-state-in-effect -- the filters are the URL's; their first page is the server's */
    setLoaded(null)
    setStatus('idle')
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [search])

  /** Every row through `last`, read again at one revision. */
  const reload = useCallback(
    async (last: ActivityItem, base: string): Promise<Loaded | null> => {
      const outcome = await loadActivityAction(userId, groupId, search, {
        through: cursorOf(last),
      }).catch(() => null)
      if (outcome?.status !== 'ok') return null
      return {
        search,
        base,
        items: outcome.items,
        hasMore: outcome.hasMore,
        totals: outcome.totals,
        revision: outcome.ledgerRevision,
      }
    },
    [userId, groupId, search],
  )

  // The page moved on (a write, a refresh) while more than its first page
  // is shown: read the rows shown again, so the list keeps its place.
  useEffect(() => {
    if (!loaded || loaded.search !== search || loaded.base === ledgerRevision) {
      return
    }
    const last = loaded.items.at(-1)
    const token = ++request.current
    if (!last) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- nothing to keep
      setLoaded(null)
      return
    }
    setStatus('loading')
    void reload(last, ledgerRevision).then((next) => {
      if (token !== request.current) return
      // Unread: back to the server's first page rather than rows from an
      // older ledger.
      setLoaded(next)
      setStatus('idle')
    })
  }, [loaded, search, ledgerRevision, reload])

  const loadMore = useCallback(() => {
    if (status === 'loading' || !pages.hasMore) return
    const last = pages.items.at(-1)
    if (!last) return
    const shown = pages.items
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
      let next: Loaded | null
      if (outcome.ledgerRevision === pages.revision) {
        next = {
          search,
          base: ledgerRevision,
          items: [...shown, ...outcome.items],
          hasMore: outcome.hasMore,
          totals: outcome.totals,
          revision: outcome.ledgerRevision,
        }
      } else {
        // The ledger changed since the rows shown were read: these can't
        // be joined to them. Read everything through the new last row.
        next = await reload(outcome.items.at(-1) ?? last, ledgerRevision)
        if (token !== request.current) return
        if (!next) {
          setStatus('error')
          announce(LOAD_FAILED)
          return
        }
      }
      const before = new Set(shown.map(keyOf))
      const added = next.items.filter((item) => !before.has(keyOf(item)))
      setFocusRow(added[0] ? keyOf(added[0]) : null)
      setLoaded(next)
      setStatus('idle')
      const total = next.totals.expenses + next.totals.settlements
      announce(
        `${added.length} more loaded. Showing ${next.items.length} of ${total}.`,
      )
    })()
  }, [status, pages, userId, groupId, search, ledgerRevision, reload, announce])

  const focused = useCallback(() => setFocusRow(null), [])
  const api = useMemo<ActivityPagesApi>(
    () => ({ ...pages, status, loadMore, announcement, focusRow, focused }),
    [pages, status, loadMore, announcement, focusRow, focused],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

const LOAD_FAILED = "Couldn't load more activity. Try again."

const keyOf = (item: ActivityItem) => `${item.kind}:${item.id}`

/**
 * Below the list: how much of it is shown, and "Load more" while there is
 * more. The live region stays mounted (an empty one is still exposed).
 * After a load, focus moves to the first row added, so the next Tab
 * continues through the new rows.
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
  const key = pages?.focusRow ?? null
  const focused = pages?.focused
  useEffect(() => {
    if (!key || !focused) return
    focused()
    const row = document.querySelector(`[data-row="${CSS.escape(key)}"]`)
    const target =
      row?.querySelector<HTMLElement>('[data-row-focus]') ??
      row?.querySelector<HTMLElement>('button, a[href]') ??
      button.current ??
      document.getElementById(ACTIVITY_HEADING_ID)
    target?.focus()
  }, [key, focused])
  if (!pages) return null
  const loading = pages.status === 'loading'
  return (
    <div className="mt-3 flex flex-col items-center gap-2 text-sm">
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
