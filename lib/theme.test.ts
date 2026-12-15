import {
  getTheme,
  parseTheme,
  setTheme,
  subscribeToTheme,
  THEME_SCRIPT,
  THEME_STORAGE_KEY,
} from './theme'

function mockOs(dark: boolean) {
  const listeners = new Set<() => void>()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: dark,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    })),
  )
  return { flip: () => listeners.forEach((fn) => fn()) }
}

const html = () => document.documentElement

afterEach(() => vi.unstubAllGlobals())

describe('parseTheme', () => {
  it.each(['light', 'dark'])('accepts %s', (value) => {
    expect(parseTheme(value)).toBe(value)
  })

  it.each([null, '', 'system', 'DARK', '"><img>', 1])('rejects %j', (value) => {
    expect(parseTheme(value)).toBeNull()
  })
})

describe('THEME_SCRIPT', () => {
  const run = () => new Function(THEME_SCRIPT)()

  it('applies a saved choice', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    run()
    expect(html()).toHaveAttribute('data-theme', 'dark')
  })

  it('leaves the OS in charge when nothing is saved', () => {
    run()
    expect(html()).not.toHaveAttribute('data-theme')
  })

  it('ignores a tampered value', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'neon')
    run()
    expect(html()).not.toHaveAttribute('data-theme')
  })

  it('survives blocked storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(run).not.toThrow()
    expect(html()).not.toHaveAttribute('data-theme')
  })
})

describe('getTheme', () => {
  it('follows the OS without a manual choice', () => {
    mockOs(true)
    expect(getTheme()).toBe('dark')
    mockOs(false)
    expect(getTheme()).toBe('light')
  })

  it('prefers the manual choice over the OS', () => {
    mockOs(true)
    html().setAttribute('data-theme', 'light')
    expect(getTheme()).toBe('light')
  })
})

describe('setTheme', () => {
  it('applies and saves the choice', () => {
    setTheme('dark')
    expect(html()).toHaveAttribute('data-theme', 'dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('still applies the choice when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    setTheme('light')
    expect(html()).toHaveAttribute('data-theme', 'light')
  })
})

describe('subscribeToTheme', () => {
  it('reports toggles, OS switches and other tabs, until unsubscribed', () => {
    const os = mockOs(false)
    const onChange = vi.fn()
    const unsubscribe = subscribeToTheme(onChange)

    setTheme('dark')
    os.flip()
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: THEME_STORAGE_KEY,
        newValue: 'light',
      }),
    )
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(html()).toHaveAttribute('data-theme', 'light')

    unsubscribe()
    setTheme('dark')
    os.flip()
    expect(onChange).toHaveBeenCalledTimes(3)
  })

  it('returns to the OS when another tab clears the choice', () => {
    mockOs(false)
    html().setAttribute('data-theme', 'dark')
    const unsubscribe = subscribeToTheme(() => {})
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: null }),
    )
    expect(html()).not.toHaveAttribute('data-theme')
    unsubscribe()
  })

  it('returns to the OS when another tab clears all storage', () => {
    mockOs(false)
    html().setAttribute('data-theme', 'dark')
    const onChange = vi.fn()
    const unsubscribe = subscribeToTheme(onChange)
    // localStorage.clear() in another tab fires a storage event with key null.
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(html()).not.toHaveAttribute('data-theme')
    expect(onChange).toHaveBeenCalledOnce()
    unsubscribe()
  })

  it('ignores other storage keys', () => {
    mockOs(false)
    const onChange = vi.fn()
    const unsubscribe = subscribeToTheme(onChange)
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }))
    expect(onChange).not.toHaveBeenCalled()
    unsubscribe()
  })
})
