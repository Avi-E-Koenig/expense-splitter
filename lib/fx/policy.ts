/**
 * Cache policy for stored market rates: pure functions of a snapshot's
 * timestamps and `now` (injected, so tests need no fake timers).
 *
 * - fresh:   now is before the provider's next update + STALE_GRACE_MS.
 * - stale:   older than that. Still usable, shown as "outdated" (the
 *            provider-down fallback).
 * - missing: no stored rate. The entry form must ask for a manual rate.
 *
 * The provider updates once a day, so a fresh rate is normally < 24 h old.
 * The grace (3 h) covers the refresher's own delay after the provider's
 * update: the Vercel cron fires an hour after it, anywhere in that hour
 * (Hobby crons have hourly precision), and a run that lands before the
 * update retries 15 minutes later (docs/fx.md §4, Schedule). It is not a
 * tolerance for a failing provider.
 *
 * Timestamps are not trusted blindly. A stored next-update is capped at
 * providerUpdatedAt + MAX_UPDATE_INTERVAL_MS (the daily plan, plus slack),
 * so a next-update of 2099 can't keep a rate fresh, or block refreshes,
 * forever. A providerUpdatedAt more than MAX_CLOCK_SKEW_MS in the future
 * makes the snapshot stale and due for refresh at once: still usable,
 * never shown as fresh. Old snapshots stay usable as stale.
 */
export const STALE_GRACE_MS = 3 * 60 * 60 * 1000
/** Never ask the provider more often than this, even after a failure. */
export const MIN_REFRESH_INTERVAL_MS = 15 * 60 * 1000
/** Longest gap we accept between provider updates: daily plan + 1 h. */
export const MAX_UPDATE_INTERVAL_MS = 25 * 60 * 60 * 1000
/** How far ahead of our clock a provider timestamp may be. */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000

export type RateStatus = 'fresh' | 'stale' | 'missing'

/** What policy needs from a stored snapshot (the later fx_rates row). */
export interface SnapshotTimes {
  readonly providerUpdatedAt: Date
  readonly nextUpdateAt: Date
}

function time(value: unknown, name: string): number {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date`)
  }
  return value.getTime()
}

/**
 * The next update we believe: the stored one, capped at updated +
 * MAX_UPDATE_INTERVAL_MS. null when updated is too far in the future to
 * trust at all.
 */
function trustedNextUpdate(
  snapshot: SnapshotTimes,
  nowMs: number,
): number | null {
  const updated = time(snapshot.providerUpdatedAt, 'providerUpdatedAt')
  const next = time(snapshot.nextUpdateAt, 'nextUpdateAt')
  if (updated > nowMs + MAX_CLOCK_SKEW_MS) return null
  return Math.min(next, updated + MAX_UPDATE_INTERVAL_MS)
}

export function rateStatus(
  snapshot: SnapshotTimes | null | undefined,
  now: Date,
): RateStatus {
  const nowMs = time(now, 'now')
  if (snapshot == null) return 'missing'
  const next = trustedNextUpdate(snapshot, nowMs)
  if (next === null) return 'stale'
  return nowMs < next + STALE_GRACE_MS ? 'fresh' : 'stale'
}

/**
 * When `snapshot` turns stale (the instant rateStatus flips to 'stale'),
 * or null when it already is at `now`, whatever happens later (a future-
 * dated snapshot is stale until refreshed). Lets a form re-judge an open
 * rate at the deadline instead of keeping the status it was read with.
 */
export function staleAt(snapshot: SnapshotTimes, now: Date): Date | null {
  const nowMs = time(now, 'now')
  const next = trustedNextUpdate(snapshot, nowMs)
  if (next === null) return null
  const at = next + STALE_GRACE_MS
  return nowMs < at ? new Date(at) : null
}

/**
 * When the refresher should next call the provider: not before the
 * provider's own next update (asking earlier returns the same rates and
 * spends quota), and not within MIN_REFRESH_INTERVAL_MS of the last
 * attempt, successful or not. With neither, now. The next update is the
 * trusted (capped) one, and an attempt time ahead of `now` counts as now.
 */
export function nextRefreshAt(
  snapshot: SnapshotTimes | null | undefined,
  lastAttemptAt: Date | null | undefined,
  now: Date,
): Date {
  const nowMs = time(now, 'now')
  let at = nowMs
  if (snapshot != null) {
    at = Math.max(at, trustedNextUpdate(snapshot, nowMs) ?? nowMs)
  }
  if (lastAttemptAt != null) {
    const attempt = Math.min(time(lastAttemptAt, 'lastAttemptAt'), nowMs)
    at = Math.max(at, attempt + MIN_REFRESH_INTERVAL_MS)
  }
  return new Date(at)
}

/** True when nextRefreshAt has arrived. */
export function shouldRefresh(
  snapshot: SnapshotTimes | null | undefined,
  lastAttemptAt: Date | null | undefined,
  now: Date,
): boolean {
  return nextRefreshAt(snapshot, lastAttemptAt, now).getTime() <= now.getTime()
}
