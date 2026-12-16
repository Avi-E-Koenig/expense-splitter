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
 * holds back this one's read.
 */
interface AccountWrites {
  /** The latest write's sequence number. */
  seq: number
  /** Writes sent and not yet answered. */
  pending: number
  /** A read deferred until no write is pending. */
  deferred: (() => void) | null
  /** A write was saved since the deferred read arrived. */
  savedSinceDeferred: boolean
}

const accounts = new Map<string, AccountWrites>()

function account(userId: string): AccountWrites {
  let a = accounts.get(userId)
  if (!a) {
    a = { seq: 0, pending: 0, deferred: null, savedSinceDeferred: false }
    accounts.set(userId, a)
  }
  return a
}

/** A theme write starts: returns its sequence number. */
export function beginThemeWrite(userId: string): number {
  const a = account(userId)
  a.pending += 1
  a.seq += 1
  return a.seq
}

/** No newer write of this account began after `seq`. */
export function isLatestThemeWrite(userId: string, seq: number): boolean {
  return account(userId).seq === seq
}

/** A write was answered (or failed): `saved` when the row was stored. */
export function endThemeWrite(userId: string, saved: boolean): void {
  const a = account(userId)
  a.pending = Math.max(0, a.pending - 1)
  if (saved) a.savedSinceDeferred = true
  if (a.pending > 0) return
  const run = a.savedSinceDeferred ? null : a.deferred
  a.deferred = null
  a.savedSinceDeferred = false
  run?.()
}

/**
 * Runs a profile read's reconciliation now, or once this account has no
 * write in flight (the latest deferred read replaces an older one).
 * Returns a cancel function: call it when the read no longer applies
 * (unmount, another account).
 */
export function reconcileWhenIdle(userId: string, run: () => void): () => void {
  const a = account(userId)
  if (a.pending === 0) {
    run()
    return () => {}
  }
  a.deferred = run
  a.savedSinceDeferred = false
  return () => {
    if (a.deferred === run) a.deferred = null
  }
}
