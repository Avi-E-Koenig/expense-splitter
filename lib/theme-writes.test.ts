import {
  beginThemeWrite,
  endThemeWrite,
  isLatestThemeWrite,
  reconcileWhenIdle,
  trackedThemeAccounts,
} from './theme-writes'
import {
  clearTheme,
  setTheme,
  subscribeToTheme,
  THEME_STORAGE_KEY,
} from './theme'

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

describe('theme writes: cleanup (#122)', () => {
  it('drops idle accounts, and an old seq is never the latest again', () => {
    const before = trackedThemeAccounts()
    const old = beginThemeWrite('c1')
    expect(trackedThemeAccounts()).toBe(before + 1)
    endThemeWrite('c1', true)
    expect(trackedThemeAccounts()).toBe(before)
    expect(isLatestThemeWrite('c1', old)).toBe(false)

    // A new write for the same account gets a fresh, higher number.
    const next = beginThemeWrite('c1')
    expect(next).toBeGreaterThan(old)
    expect(isLatestThemeWrite('c1', old)).toBe(false)
    expect(isLatestThemeWrite('c1', next)).toBe(true)
    endThemeWrite('c1', false)
    expect(trackedThemeAccounts()).toBe(before)
  })

  it('keeps an account while a read is deferred, drops it once it ran', () => {
    const before = trackedThemeAccounts()
    beginThemeWrite('c2')
    const run = vi.fn()
    reconcileWhenIdle('c2', run)
    expect(trackedThemeAccounts()).toBe(before + 1)
    endThemeWrite('c2', false)
    expect(run).toHaveBeenCalledOnce()
    expect(trackedThemeAccounts()).toBe(before)
  })

  it('a read for an untracked account runs at once without tracking it', () => {
    const before = trackedThemeAccounts()
    const run = vi.fn()
    reconcileWhenIdle('c3', run)
    expect(run).toHaveBeenCalledOnce()
    expect(trackedThemeAccounts()).toBe(before)
  })
})

describe('theme writes: other tabs (#122)', () => {
  it("another tab's theme change makes a pending answer non-latest", () => {
    const unsubscribe = subscribeToTheme(() => {})
    const write = beginThemeWrite('x1')
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }),
    )
    expect(isLatestThemeWrite('x1', write)).toBe(false)
    endThemeWrite('x1', true)
    unsubscribe()
  })

  it('drops a deferred read that predates the change, even if the write fails', () => {
    const unsubscribe = subscribeToTheme(() => {})
    beginThemeWrite('x3')
    const stale = vi.fn()
    reconcileWhenIdle('x3', stale)
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }),
    )
    endThemeWrite('x3', false)
    expect(stale).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('a clear that removed no theme leaves the write latest', () => {
    clearTheme()
    const unsubscribe = subscribeToTheme(() => {})
    const write = beginThemeWrite('x4')
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(isLatestThemeWrite('x4', write)).toBe(true)
    endThemeWrite('x4', true)
    unsubscribe()
  })

  it('a clear that removed a theme makes a pending answer non-latest', () => {
    setTheme('dark')
    const unsubscribe = subscribeToTheme(() => {})
    const write = beginThemeWrite('x5')
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(isLatestThemeWrite('x5', write)).toBe(false)
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
    endThemeWrite('x5', true)
    unsubscribe()
  })

  it('a clear after a failed save keeps the page-only theme and the write', () => {
    clearTheme()
    const unsubscribe = subscribeToTheme(() => {})
    const setItem = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      })
    setTheme('dark') // shown on this page only: storage refused it
    setItem.mockRestore()
    const write = beginThemeWrite('x6')
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(isLatestThemeWrite('x6', write)).toBe(true)
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    endThemeWrite('x6', true)
    unsubscribe()
  })

  it('a clear that removed a theme reaches every subscriber', () => {
    setTheme('dark')
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribeFirst = subscribeToTheme(first)
    const unsubscribeSecond = subscribeToTheme(second)
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    unsubscribeFirst()
    unsubscribeSecond()
  })

  it('a storage change to another key leaves the write latest', () => {
    const unsubscribe = subscribeToTheme(() => {})
    const write = beginThemeWrite('x2')
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'other', newValue: 'x' }),
    )
    expect(isLatestThemeWrite('x2', write)).toBe(true)
    endThemeWrite('x2', true)
    unsubscribe()
  })
})
