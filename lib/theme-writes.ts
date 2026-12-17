/**
 * Theme writes to the profile (#27), per account, in this tab. Two paths
 * write the theme: the header toggle (ThemeSync) and the settings form.
 * Every set_preferences answer carries the stored theme, so:
 * - an answer is applied only if no newer write began since (a slow form
 *   save must not undo a toggle made while it was pending);
 * - a profile read that arrives while one of the account's writes is in
 *   flight is deferred: it may predate the write. When the last write
 *   settles, the deferred read runs, unless a write since then was saved:
 *   then the read is stale, and the save's own revalidation brings a
 *   fresh one.
 * Accounts never share state, so another account's pending write never
 * holds back this one's read. An account's entry lives only while it has a
 * write in flight or a deferred read: an idle one is dropped (#122).
 * Sequence numbers come from one counter for the whole tab, so a dropped
 * and re-created entry never reports an old write as the latest.
 * The theme is device-wide (localStorage), so a change made in another tab
 * supersedes every write in flight here (supersedeThemeWrites).
 */
interface AccountWrites {
  /** The sequence number a write must hold to be the latest. */
  latest: number
  /** Writes sent and not yet answered. */
  pending: number
  /** A read deferred until no write is pending. */
  deferred: (() => void) | null
  /** A write was saved since the deferred read arrived. */
  savedSinceDeferred: boolean
}

const accounts = new Map<string, AccountWrites>()
let lastSeq = 0

function dropIfIdle(userId: string, a: AccountWrites): void {
  if (a.pending === 0 && a.deferred === null && accounts.get(userId) === a) {
    accounts.delete(userId)
  }
}

/** A theme write starts: returns its sequence number. */
export function beginThemeWrite(userId: string): number {
  let a = accounts.get(userId)
  if (!a) {
    a = { latest: 0, pending: 0, deferred: null, savedSinceDeferred: false }
    accounts.set(userId, a)
  }
  a.pending += 1
  a.latest = ++lastSeq
  return a.latest
}

/**
 * No newer write of this account, and no theme change from another tab,
 * began after `seq`. Only meaningful while the write is in flight.
 */
export function isLatestThemeWrite(userId: string, seq: number): boolean {
  return accounts.get(userId)?.latest === seq
}

/**
 * The device's theme changed in another tab (storage event): every write in
 * flight here is older than it, so none may apply its answer, and a read
 * deferred behind one predates the change, so it is dropped too (a failed
 * write would otherwise run it and put the older theme back).
 */
export function supersedeThemeWrites(): void {
  for (const a of accounts.values()) {
    a.latest = ++lastSeq
    a.deferred = null
  }
}

/** A write was answered (or failed): `saved` when the row was stored. */
export function endThemeWrite(userId: string, saved: boolean): void {
  const a = accounts.get(userId)
  if (!a) return
  a.pending = Math.max(0, a.pending - 1)
  if (saved) a.savedSinceDeferred = true
  if (a.pending > 0) return
  const run = a.savedSinceDeferred ? null : a.deferred
  a.deferred = null
  a.savedSinceDeferred = false
  dropIfIdle(userId, a)
  run?.()
}

/** How many accounts have state here (for tests: idle ones are dropped). */
export function trackedThemeAccounts(): number {
  return accounts.size
}

/**
 * Runs a profile read's reconciliation now, or once this account has no
 * write in flight (the latest deferred read replaces an older one).
 * Returns a cancel function: call it when the read no longer applies
 * (unmount, another account).
 */
export function reconcileWhenIdle(userId: string, run: () => void): () => void {
  const a = accounts.get(userId)
  if (!a || a.pending === 0) {
    run()
    return () => {}
  }
  a.deferred = run
  a.savedSinceDeferred = false
  return () => {
    if (a.deferred === run) a.deferred = null
  }
}
