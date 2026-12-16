import { act, renderHook } from '@testing-library/react'
import type { FxPairResult } from '@/app/groups/[id]/fx-actions'
import { rateStatus } from '@/lib/fx/policy'
import type { QuoteState } from '@/lib/fx/quote'
import { useFxQuote } from './use-fx-quote'

// The quote's "now" (checkedAt) follows the clock: an open form turns
// outdated at the policy deadline, and a reused read is re-judged on reopen.

const fx = vi.hoisted(() =>
  vi.fn<(from: string, to: string) => Promise<FxPairResult>>(),
)
vi.mock('@/app/groups/[id]/fx-actions', () => ({
  readFxPairAction: (from: string, to: string) => fx(from, to),
}))

const HOUR = 3_600_000
const MIN = 60_000

/** Updated 2 h ago, next update in 22 h: stale in 25 h (22 h + 3 h grace). */
function answer(): FxPairResult {
  const updated = Date.now() - 2 * HOUR
  return {
    status: 'ok',
    pair: {
      rate: '160',
      snapshot_id: '1',
      provider_updated_at: new Date(updated).toISOString(),
      next_update_at: new Date(updated + 24 * HOUR).toISOString(),
    },
  }
}

const status = (s: QuoteState | null) => {
  if (s?.kind !== 'ready') throw new Error(`not ready: ${s?.kind}`)
  return rateStatus(s.quote, s.checkedAt)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-12-16T00:00:00Z'))
  fx.mockReset()
  fx.mockImplementation(async () => answer())
})
afterEach(() => vi.useRealTimers())

async function open(enabled = true) {
  const hook = renderHook(
    ({ on }: { on: boolean }) => useFxQuote('USD', 'JPY', on),
    { initialProps: { on: enabled } },
  )
  await act(async () => {})
  return hook
}

describe('useFxQuote freshness', () => {
  it('turns stale at the policy deadline while the form stays open', async () => {
    const { result } = await open()
    expect(status(result.current)).toBe('fresh')

    await act(async () => vi.advanceTimersByTime(25 * HOUR - MIN))
    expect(status(result.current)).toBe('fresh')
    await act(async () => vi.advanceTimersByTime(MIN + 1))
    expect(status(result.current)).toBe('stale')
    expect(fx).toHaveBeenCalledTimes(1)
  })

  it('a timer that fires early by the wall clock re-arms until stale', async () => {
    const { result } = await open()
    // The wall clock lags the timer clock by 5 ms: the first wake-up
    // comes just before the deadline.
    vi.setSystemTime(Date.now() - 5)
    await act(async () => vi.advanceTimersByTime(25 * HOUR + 1))
    expect(status(result.current)).toBe('fresh')
    await act(async () => vi.advanceTimersByTime(10))
    expect(status(result.current)).toBe('stale')
  })

  it('re-judges a reused read on reopen, by the clock at reopening', async () => {
    const hook = await open()
    expect(status(hook.result.current)).toBe('fresh')
    hook.rerender({ on: false })
    expect(hook.result.current).toBeNull()

    // Closed: no timer re-judges it. Reopen within the reuse window...
    vi.setSystemTime(Date.now() + 4 * MIN)
    hook.rerender({ on: true })
    await act(async () => {})
    expect(fx).toHaveBeenCalledTimes(1) // reused, not read again
    const s = hook.result.current
    expect(s?.kind === 'ready' && s.checkedAt.getTime()).toBe(Date.now())
  })

  it('a reused read past its deadline is stale on reopen', async () => {
    // A pair already 24 h 58 min old: 2 min from its deadline.
    fx.mockImplementation(async () => {
      const r = answer()
      if (r.status !== 'ok' || !r.pair) return r
      const updated = Date.now() - 24 * HOUR - 58 * MIN
      return {
        status: 'ok',
        pair: {
          ...r.pair,
          provider_updated_at: new Date(updated).toISOString(),
          next_update_at: new Date(updated + 22 * HOUR).toISOString(),
        },
      }
    })
    const hook = await open()
    expect(status(hook.result.current)).toBe('fresh')
    hook.rerender({ on: false })
    vi.setSystemTime(Date.now() + 3 * MIN)
    hook.rerender({ on: true })
    await act(async () => {})
    expect(fx).toHaveBeenCalledTimes(1)
    expect(status(hook.result.current)).toBe('stale')
  })
})
