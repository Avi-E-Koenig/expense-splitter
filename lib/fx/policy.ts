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
 * The grace hour covers the refresher's own delay after the provider's
 * update; it is not a tolerance for a failing provider.
 */
export const STALE_GRACE_MS = 60 * 60 * 1000
/** Never ask the provider more often than this, even after a failure. */
export const MIN_REFRESH_INTERVAL_MS = 15 * 60 * 1000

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

export function rateStatus(
  snapshot: SnapshotTimes | null | undefined,
  now: Date,
): RateStatus {
  const nowMs = time(now, 'now')
  if (snapshot == null) return 'missing'
  time(snapshot.providerUpdatedAt, 'providerUpdatedAt')
  const next = time(snapshot.nextUpdateAt, 'nextUpdateAt')
  return nowMs < next + STALE_GRACE_MS ? 'fresh' : 'stale'
}

/**
 * When the refresher should next call the provider: not before the
 * provider's own next update (asking earlier returns the same rates and
 * spends quota), and not within MIN_REFRESH_INTERVAL_MS of the last
 * attempt, successful or not. With neither, now.
 */
export function nextRefreshAt(
  snapshot: Pick<SnapshotTimes, 'nextUpdateAt'> | null | undefined,
  lastAttemptAt: Date | null | undefined,
  now: Date,
): Date {
  let at = time(now, 'now')
  if (snapshot != null) {
    at = Math.max(at, time(snapshot.nextUpdateAt, 'nextUpdateAt'))
  }
  if (lastAttemptAt != null) {
    at = Math.max(
      at,
      time(lastAttemptAt, 'lastAttemptAt') + MIN_REFRESH_INTERVAL_MS,
    )
  }
  return new Date(at)
}

/** True when nextRefreshAt has arrived. */
export function shouldRefresh(
  snapshot: Pick<SnapshotTimes, 'nextUpdateAt'> | null | undefined,
  lastAttemptAt: Date | null | undefined,
  now: Date,
): boolean {
  return nextRefreshAt(snapshot, lastAttemptAt, now).getTime() <= now.getTime()
}
