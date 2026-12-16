import {
  beginThemeWrite,
  endThemeWrite,
  isLatestThemeWrite,
  reconcileWhenIdle,
} from './theme-writes'

// Each test uses its own account ids: the state is per account.
describe('theme writes', () => {
  it('runs a read at once when nothing is in flight', () => {
    const run = vi.fn()
    reconcileWhenIdle('t1', run)
    expect(run).toHaveBeenCalledOnce()
  })

  it('only the latest write may apply its answer', () => {
    const first = beginThemeWrite('t2')
    const second = beginThemeWrite('t2')
    expect(isLatestThemeWrite('t2', first)).toBe(false)
    expect(isLatestThemeWrite('t2', second)).toBe(true)
    endThemeWrite('t2', true)
    endThemeWrite('t2', true)
  })

  it('defers a read until the last write settles; a save makes it stale', () => {
    beginThemeWrite('t3')
    beginThemeWrite('t3')
    const stale = vi.fn()
    reconcileWhenIdle('t3', stale)
    endThemeWrite('t3', true) // one saved: the read predates it
    endThemeWrite('t3', false)
    expect(stale).not.toHaveBeenCalled()

    beginThemeWrite('t3')
    const kept = vi.fn()
    reconcileWhenIdle('t3', kept)
    endThemeWrite('t3', false)
    expect(kept).toHaveBeenCalledOnce()
  })

  it('a newer deferred read replaces an older one; cancel drops it', () => {
    beginThemeWrite('t4')
    const older = vi.fn()
    const newer = vi.fn()
    reconcileWhenIdle('t4', older)
    const cancel = reconcileWhenIdle('t4', newer)
    cancel()
    endThemeWrite('t4', false)
    expect(older).not.toHaveBeenCalled()
    expect(newer).not.toHaveBeenCalled()
  })

  it('accounts are independent', () => {
    beginThemeWrite('t5a')
    const b = vi.fn()
    reconcileWhenIdle('t5b', b)
    expect(b).toHaveBeenCalledOnce()
    endThemeWrite('t5a', false)
  })
})
