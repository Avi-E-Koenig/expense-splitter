/**
 * The guest's save prompts (#18 part C, docs/guest-upgrade.md): how many
 * ledger changes this guest has made in this browser, and whether they
 * dismissed the nudge. In localStorage, per user id: the server can't tell
 * a guest's own changes from the seeded demo rows cheaply, and a dismissal
 * is a per-browser choice (Avi, 2026-12-17).
 *
 * A "change" is a write the server confirmed: an expense added, edited or
 * deleted, a payment recorded or deleted. The write paths announce it with
 * `noteLedgerChange`; the sidebar's `GuestChangeCounter`, mounted only for
 * guests, counts it. So a permanent account's writes are never stored.
 *
 * Each change carries its request id, and a request counts once: a retried
 * request can be confirmed twice (the original answer and its replay, e.g.
 * in two tabs). Accepted trade-off: two tabs writing the record at the same
 * moment can lose an increment (no cross-tab lock); that only delays the
 * nudge by a change.
 */
import { PREFIX, readStored, UUID, writeStored } from '@/lib/ledger/requests'

/** The nudge shows from this many changes on. */
export const NUDGE_AFTER = 3

/** Avi's approved wording (2026-12-17), for the sidebar note and the nudge. */
export const GUEST_PROMPT =
  "You're using a guest account. Save it with Google or email to keep your groups on any device."

export interface NudgeState {
  changes: number
  dismissed: boolean
  /** Request ids already counted: at most NUDGE_AFTER, then counting stops. */
  counted: string[]
}

export const DEFAULT_NUDGE: NudgeState = {
  changes: 0,
  dismissed: false,
  counted: [],
}

export const nudgeKey = (userId: string) => `${PREFIX}:guest-nudge:${userId}`

/** The stored state merged with the defaults: a bad field is a default. */
export function readNudge(userId: string): NudgeState {
  const raw = readStored(nudgeKey(userId))
  const stored =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const changes = stored.changes
  return {
    changes:
      typeof changes === 'number' &&
      Number.isSafeInteger(changes) &&
      changes > 0
        ? changes
        : DEFAULT_NUDGE.changes,
    dismissed:
      typeof stored.dismissed === 'boolean'
        ? stored.dismissed
        : DEFAULT_NUDGE.dismissed,
    counted: Array.isArray(stored.counted)
      ? stored.counted
          .filter((id): id is string => typeof id === 'string' && UUID.test(id))
          .slice(0, NUDGE_AFTER)
      : [...DEFAULT_NUDGE.counted],
  }
}

export const nudgeDue = ({ changes, dismissed }: NudgeState) =>
  !dismissed && changes >= NUDGE_AFTER

// Same-tab subscribers; other tabs hear the `storage` event.
const UPDATED = 'expense-splitter:guest-nudge-updated'
const CHANGE = 'expense-splitter:ledger-change'

function write(userId: string, next: NudgeState) {
  writeStored(nudgeKey(userId), next)
  window.dispatchEvent(new CustomEvent(UPDATED, { detail: userId }))
}

/** One confirmed write of `requestId`; a request already counted is not. */
export function countGuestChange(userId: string, requestId: string) {
  if (!UUID.test(requestId)) return
  const now = readNudge(userId)
  // Past the threshold the exact count no longer matters: stop writing (so
  // the id set stays bounded).
  if (now.changes >= NUDGE_AFTER || now.counted.includes(requestId)) return
  write(userId, {
    ...now,
    changes: now.changes + 1,
    counted: [...now.counted, requestId].slice(-NUDGE_AFTER),
  })
}

export function dismissNudge(userId: string) {
  write(userId, { ...readNudge(userId), dismissed: true })
}

/** For useSyncExternalStore: calls back when this user's state changes. */
export function subscribeNudge(userId: string, onChange: () => void) {
  const mine = (event: Event) => {
    if ((event as CustomEvent).detail === userId) onChange()
  }
  const other = (event: StorageEvent) => {
    if (event.key === null || event.key === nudgeKey(userId)) onChange()
  }
  window.addEventListener(UPDATED, mine)
  window.addEventListener('storage', other)
  return () => {
    window.removeEventListener(UPDATED, mine)
    window.removeEventListener('storage', other)
  }
}

/**
 * A ledger write the server confirmed. Every write path calls this for any
 * user; only a guest's counter (if mounted) listens.
 */
export function noteLedgerChange(userId: string, requestId: string) {
  window.dispatchEvent(
    new CustomEvent(CHANGE, { detail: { userId, requestId } }),
  )
}

/** Calls back, with its request id, on each confirmed write by this user. */
export function onLedgerChange(
  userId: string,
  callback: (requestId: string) => void,
) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail as
      { userId?: unknown; requestId?: unknown } | undefined
    if (detail?.userId === userId && typeof detail.requestId === 'string') {
      callback(detail.requestId)
    }
  }
  window.addEventListener(CHANGE, listener)
  return () => window.removeEventListener(CHANGE, listener)
}
