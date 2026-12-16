// @vitest-environment node
import { formatMoney } from '@/lib/money/format'
import {
  acceptLanguageLocale,
  DEFAULT_PREFERENCES,
  mergePreferences,
  preferenceArgs,
  NUMBER_FORMATS,
  resolveLocale,
  STYLE_LOCALE,
} from './contract'

describe('mergePreferences', () => {
  it('is the defaults with no row', () => {
    expect(mergePreferences(null)).toEqual(DEFAULT_PREFERENCES)
    expect(mergePreferences(undefined)).toEqual(DEFAULT_PREFERENCES)
    expect(mergePreferences({})).toEqual(DEFAULT_PREFERENCES)
  })

  it('takes each valid field, defaults each bad or missing one', () => {
    expect(
      mergePreferences({
        default_currency: 'EUR',
        number_format: '1.234,56',
        theme: 'dark',
      }),
    ).toEqual({
      defaultCurrency: 'EUR',
      numberFormat: '1.234,56',
      theme: 'dark',
    })
    expect(
      mergePreferences({
        default_currency: 'XXX',
        number_format: 'de-DE',
        theme: 'sepia',
        extra: 1,
      }),
    ).toEqual(DEFAULT_PREFERENCES)
    expect(mergePreferences({ theme: 'light' })).toEqual({
      ...DEFAULT_PREFERENCES,
      theme: 'light',
    })
  })
})

describe('each style formats as it reads', () => {
  it.each(NUMBER_FORMATS.filter((f) => f !== 'auto'))('%s', (style) => {
    const locale = STYLE_LOCALE[style as keyof typeof STYLE_LOCALE]
    // The digits as the style shows them (the symbol may sit either side).
    const shown = formatMoney(123456n, 'USD', locale)
      .replace(/[^\d.,'   ’]/g, '')
      .trim()
    expect(shown.replace(/[  ]/g, ' ').replace(/’/g, "'")).toBe(style)
  })
})

describe('acceptLanguageLocale', () => {
  it.each([
    [null, 'en-US'],
    ['', 'en-US'],
    ['de-DE,de;q=0.9,en;q=0.8', 'de-DE'],
    ['en;q=0.5, fr-FR', 'fr-FR'],
    ['*', 'en-US'],
    ['not a tag!!, de', 'de'],
    ['de;q=0, it', 'it'],
    // Q is case-insensitive: German is refused, not taken at weight 1.
    ['de;Q=0,en;q=0.8', 'en'],
    ['de;Q=0.9, fr;q=0.5', 'de'],
    // An out-of-range or malformed weight drops that entry only.
    ['de;q=2, fr;q=0.5', 'fr'],
    ['de;q=-1, fr;q=0.5', 'fr'],
    ['de;q=0.5000, fr;q=0.4', 'fr'],
    ['de;q=abc, fr;q=0.4', 'fr'],
    ['de;q=1.000, fr', 'de'],
    // Extensions and private use are dropped: only Intl's own locales come out.
    ['en-US-x-123', 'en-US'],
    ['de-DE-u-nu-arab', 'de-DE'],
    ['DE-de', 'de-DE'],
    ['en-Latn-US', 'en'],
  ])('%j → %s', (header, locale) => {
    expect(acceptLanguageLocale(header)).toBe(locale)
  })
})

describe('acceptLanguageLocale keeps the set of locales bounded', () => {
  it('maps many distinct headers onto few locales', () => {
    const out = new Set(
      Array.from({ length: 500 }, (_, i) =>
        acceptLanguageLocale(`en-US-x-${i.toString(36)}, de-DE-u-cu-x${i}`),
      ),
    )
    expect([...out]).toEqual(['en-US'])
  })

  it('reads at most 16 entries of a header', () => {
    const header = [...Array.from({ length: 16 }, () => 'zz'), 'de'].join(',')
    expect(acceptLanguageLocale(header)).toBe('en-US')
  })
})

describe('resolveLocale', () => {
  it('auto follows the request; a style ignores it', () => {
    expect(resolveLocale('auto', 'de-DE')).toBe('de-DE')
    expect(resolveLocale('1,234.56', 'de-DE')).toBe('en-US')
    expect(resolveLocale("1'234.56", null)).toBe('de-CH')
  })
})

describe('preferenceArgs', () => {
  it('sends only the fields given; the rest stay unchanged (null)', () => {
    expect(preferenceArgs({ theme: 'dark' })).toEqual({
      p_default_currency: null,
      p_number_format: null,
      p_theme: 'dark',
    })
    expect(preferenceArgs({ numberFormat: '1.234,56' })).toEqual({
      p_default_currency: null,
      p_number_format: '1.234,56',
      p_theme: null,
    })
  })

  it("a currency sets it; clearing it sends '' (never null)", () => {
    expect(preferenceArgs({ defaultCurrency: 'EUR' }).p_default_currency).toBe(
      'EUR',
    )
    expect(preferenceArgs({ defaultCurrency: null }).p_default_currency).toBe(
      '',
    )
    expect(preferenceArgs({}).p_default_currency).toBeNull()
  })

  it('an undefined currency leaves it unchanged (only null clears)', () => {
    expect(preferenceArgs({ defaultCurrency: undefined })).toEqual({
      p_default_currency: null,
      p_number_format: null,
      p_theme: null,
    })
  })
})
