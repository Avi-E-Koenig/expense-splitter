import fc from 'fast-check'
import {
  MAX_CLOCK_SKEW_MS,
  MAX_UPDATE_INTERVAL_MS,
  MIN_REFRESH_INTERVAL_MS,
  STALE_GRACE_MS,
  nextRefreshAt,
  rateStatus,
  shouldRefresh,
  staleAt,
} from './policy'

const HOUR = 60 * 60 * 1000
const updated = new Date('2026-12-15T00:00:01Z')
const next = new Date('2026-12-16T00:00:01Z')
const snapshot = { providerUpdatedAt: updated, nextUpdateAt: next }
const at = (ms: number) => new Date(next.getTime() + ms)

describe('rateStatus', () => {
  it('is missing with no snapshot: a manual rate is required', () => {
    expect(rateStatus(null, next)).toBe('missing')
    expect(rateStatus(undefined, next)).toBe('missing')
  })

  it('is fresh until the grace (3 h) after the next update', () => {
    expect(rateStatus(snapshot, updated)).toBe('fresh')
    expect(rateStatus(snapshot, at(0))).toBe('fresh')
    expect(rateStatus(snapshot, at(STALE_GRACE_MS - 1))).toBe('fresh')
  })

  it('is stale (shown as outdated) from then on: the provider-down case', () => {
    // 3 h: the cron's hour of jitter after the provider's update, plus
    // retries (docs/fx.md §4).
    expect(STALE_GRACE_MS).toBe(3 * HOUR)
    expect(rateStatus(snapshot, at(STALE_GRACE_MS))).toBe('stale')
    expect(rateStatus(snapshot, at(30 * 24 * HOUR))).toBe('stale')
  })

  it('never goes from stale back to fresh as time passes', () => {
    fc.assert(
      fc.property(
        // From providerUpdatedAt on (earlier, the snapshot is from the future).
        fc.integer({ min: -24 * HOUR, max: 48 * HOUR }),
        fc.integer({ min: 0, max: 48 * HOUR }),
        (t, later) => {
          if (rateStatus(snapshot, at(t)) === 'stale') {
            expect(rateStatus(snapshot, at(t + later))).toBe('stale')
          }
        },
      ),
    )
  })

  it.each([
    ['an invalid now', null, new Date('nope')],
    ['a non-Date now', null, '2026-12-15' as never],
    [
      'an invalid nextUpdateAt',
      { providerUpdatedAt: updated, nextUpdateAt: new Date(NaN) },
      next,
    ],
    [
      'a string providerUpdatedAt',
      { providerUpdatedAt: '2026' as never, nextUpdateAt: next },
      next,
    ],
  ])('throws on %s', (_, snap, now) => {
    expect(() => rateStatus(snap, now)).toThrow(RangeError)
  })
})

describe('untrusted timestamps', () => {
  const far = {
    providerUpdatedAt: updated,
    nextUpdateAt: new Date('2099-01-01T00:00:00Z'),
  }
  const capped = updated.getTime() + MAX_UPDATE_INTERVAL_MS

  it('caps a far next-update at the daily plan: stale after it, not fresh until 2099', () => {
    expect(rateStatus(far, new Date(capped + STALE_GRACE_MS - 1))).toBe('fresh')
    expect(rateStatus(far, new Date(capped + STALE_GRACE_MS))).toBe('stale')
    expect(rateStatus(far, new Date('2098-12-31T00:00:00Z'))).toBe('stale')
  })

  it('does not let a far next-update block refreshes', () => {
    expect(nextRefreshAt(far, null, updated)).toEqual(new Date(capped))
  })

  it('makes a snapshot from the future stale and due now, but small skew is fine', () => {
    const now = new Date('2026-12-15T12:00:00Z')
    const future = (ms: number) => ({
      providerUpdatedAt: new Date(now.getTime() + ms),
      nextUpdateAt: new Date(now.getTime() + ms + 24 * HOUR),
    })
    expect(rateStatus(future(MAX_CLOCK_SKEW_MS), now)).toBe('fresh')
    expect(rateStatus(future(MAX_CLOCK_SKEW_MS + 1), now)).toBe('stale')
    expect(rateStatus(future(80 * 365 * 24 * HOUR), now)).toBe('stale')
    expect(shouldRefresh(future(HOUR), null, now)).toBe(true)
  })

  it('keeps an old snapshot usable as stale', () => {
    expect(rateStatus(snapshot, new Date('2030-01-01T00:00:00Z'))).toBe('stale')
  })

  it('counts an attempt time ahead of now as now', () => {
    const now = new Date('2026-12-15T12:00:00Z')
    const ahead = new Date('2099-01-01T00:00:00Z')
    expect(nextRefreshAt(null, ahead, now)).toEqual(
      new Date(now.getTime() + MIN_REFRESH_INTERVAL_MS),
    )
  })
})

describe('nextRefreshAt / shouldRefresh', () => {
  const now = new Date('2026-12-15T12:00:00Z')

  it('refreshes at once with nothing stored and no attempt yet', () => {
    expect(nextRefreshAt(null, null, now)).toEqual(now)
    expect(shouldRefresh(null, null, now)).toBe(true)
  })

  it('waits for the provider’s next update', () => {
    expect(nextRefreshAt(snapshot, null, now)).toEqual(next)
    expect(shouldRefresh(snapshot, null, now)).toBe(false)
    expect(shouldRefresh(snapshot, null, next)).toBe(true)
  })

  it('backs off after an attempt, even a failed one', () => {
    const attempt = new Date(next.getTime() + 60_000)
    const after = new Date(next.getTime() + 2 * 60_000)
    expect(nextRefreshAt(snapshot, attempt, after)).toEqual(
      new Date(attempt.getTime() + MIN_REFRESH_INTERVAL_MS),
    )
    expect(shouldRefresh(snapshot, attempt, after)).toBe(false)
  })

  it('is never before now, the next update or the backoff', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -24 * HOUR, max: 48 * HOUR }), // now ≥ updated
        fc.integer({ min: -48 * HOUR, max: 48 * HOUR }),
        fc.boolean(),
        (nowOffset, attemptOffset, hasSnapshot) => {
          const n = at(nowOffset)
          const attempt = at(attemptOffset)
          const r = nextRefreshAt(hasSnapshot ? snapshot : null, attempt, n)
          expect(r.getTime()).toBeGreaterThanOrEqual(n.getTime())
          expect(r.getTime()).toBeGreaterThanOrEqual(
            Math.min(attempt.getTime(), n.getTime()) + MIN_REFRESH_INTERVAL_MS,
          )
          if (hasSnapshot) {
            expect(r.getTime()).toBeGreaterThanOrEqual(next.getTime())
          }
        },
      ),
    )
  })
})

describe('staleAt', () => {
  const snap = {
    providerUpdatedAt: new Date('2026-12-16T00:00:00Z'),
    nextUpdateAt: new Date('2026-12-17T00:00:00Z'),
  }

  it('is the instant rateStatus flips, and null once it has', () => {
    const at = staleAt(snap, new Date('2026-12-16T12:00:00Z'))!
    expect(at.toISOString()).toBe('2026-12-17T03:00:00.000Z')
    expect(rateStatus(snap, new Date(at.getTime() - 1))).toBe('fresh')
    expect(rateStatus(snap, at)).toBe('stale')
    expect(staleAt(snap, at)).toBeNull()
  })

  it('caps a far next update, and is null for a future-dated snapshot', () => {
    const far = { ...snap, nextUpdateAt: new Date('2099-01-01T00:00:00Z') }
    expect(staleAt(far, new Date('2026-12-16T00:00:00Z'))!.toISOString()).toBe(
      '2026-12-17T04:00:00.000Z',
    )
    expect(staleAt(snap, new Date('2026-12-15T00:00:00Z'))).toBeNull()
  })
})
