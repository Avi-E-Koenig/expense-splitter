import { SUPPORTED_CURRENCIES } from '../money/currencies'
import {
  FALLBACK_CURRENCY_NAMES,
  currencyName,
  formatRate,
  freshnessText,
  rateLabel,
} from './display'

describe('formatRate', () => {
  it('shows the direction: what 1 FROM buys', () => {
    expect(formatRate('USD', 'EUR', '0.92')).toBe('1 USD = 0.92 EUR')
    expect(formatRate('JPY', 'USD', '0.0067')).toBe('1 JPY = 0.0067 USD')
  })

  it('shows every digit, grouped by locale, with no float rounding', () => {
    expect(formatRate('USD', 'KRW', '1324.8202')).toBe('1 USD = 1,324.8202 KRW')
    expect(formatRate('USD', 'KRW', '123456789.123456789012')).toBe(
      '1 USD = 123,456,789.123456789012 KRW',
    )
    expect(formatRate('EUR', 'USD', '1.08', 'de-DE')).toBe('1 EUR = 1,08 USD')
  })

  it('refuses an invalid rate or currency', () => {
    expect(() => formatRate('USD', 'EUR', '-1')).toThrow()
    expect(() => formatRate('USD', 'EUR', '1e3')).toThrow()
    expect(() => formatRate('USD', 'XXX' as never, '1')).toThrow()
  })
})

describe('currencyName', () => {
  it('expands every supported code', () => {
    for (const code of SUPPORTED_CURRENCIES) {
      const name = currencyName(code)
      expect(name).not.toBe(code)
      expect(name.length).toBeGreaterThan(3)
    }
    expect(currencyName('JPY')).toBe('Japanese Yen')
  })

  it('falls back to English names when Intl.DisplayNames is missing', () => {
    vi.stubGlobal('Intl', { ...Intl, DisplayNames: undefined })
    try {
      expect(currencyName('KWD')).toBe('Kuwaiti Dinar')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('falls back when DisplayNames has no name (returns the code)', () => {
    class NoData {
      of(code: string) {
        return code
      }
    }
    vi.stubGlobal('Intl', { ...Intl, DisplayNames: NoData })
    try {
      expect(currencyName('BHD')).toBe('Bahraini Dinar')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('falls back on a bad locale', () => {
    expect(currencyName('USD', 'not a locale!')).toBe('US Dollar')
  })

  it('has a fallback for exactly the supported codes', () => {
    expect(Object.keys(FALLBACK_CURRENCY_NAMES).sort()).toEqual(
      [...SUPPORTED_CURRENCIES].sort(),
    )
  })
})

describe('rateLabel', () => {
  it('spells the rate out for screen readers', () => {
    expect(rateLabel('USD', 'EUR', '0.92')).toBe('1 US Dollar equals 0.92 Euro')
  })
})

describe('freshnessText', () => {
  const now = new Date('2026-12-15T12:00:00Z')
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000)

  it('asks for a manual rate when missing', () => {
    expect(freshnessText('missing', null, now)).toBe(
      'No market rate available. Enter a manual rate.',
    )
  })

  it.each([
    [0, 'Market rate, updated this minute'],
    [0.5, 'Market rate, updated 30 minutes ago'],
    [3, 'Market rate, updated 3 hours ago'],
    [3.9, 'Market rate, updated 3 hours ago'],
    [47, 'Market rate, updated 47 hours ago'],
  ])('fresh, %s h old', (h, text) => {
    expect(freshnessText('fresh', hoursAgo(h), now)).toBe(text)
  })

  it('marks a stale rate outdated', () => {
    expect(freshnessText('stale', hoursAgo(72), now)).toBe(
      'Outdated: market rate from 3 days ago',
    )
  })

  it('reads a future timestamp (clock skew) as now', () => {
    expect(freshnessText('fresh', hoursAgo(-2), now)).toBe(
      'Market rate, updated this minute',
    )
  })

  it('throws without a valid timestamp for fresh or stale', () => {
    expect(() => freshnessText('fresh', null, now)).toThrow(RangeError)
    expect(() => freshnessText('stale', new Date(NaN), now)).toThrow(RangeError)
    expect(() => freshnessText('bogus' as never, now, now)).toThrow(RangeError)
  })
})
