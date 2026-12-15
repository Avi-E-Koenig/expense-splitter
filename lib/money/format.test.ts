import fc from 'fast-check'
import { SUPPORTED_CURRENCIES, minorUnits } from './currencies'
import { formatMoney } from './format'

// Intl output can contain non-breaking or narrow spaces; compare on plain ones.
// Exact strings follow Node 24's ICU (CI's runtime); browsers may differ.
const plain = (text: string) => text.replace(/[  ]/g, ' ')

describe('formatMoney', () => {
  it.each([
    [123456n, 'USD', 'en-US', '$1,234.56'],
    [123456n, 'EUR', 'de-DE', '1.234,56 €'],
    [123456n, 'EUR', 'fr-FR', '1 234,56 €'],
    [123456n, 'CHF', 'de-CH', "CHF 1'234.56"],
    [123456n, 'JPY', 'en-US', '¥123,456'],
    [1234567890n, 'INR', 'en-IN', '₹1,23,45,678.90'],
    [1005n, 'KWD', 'en-US', 'KWD 1.005'],
    [0n, 'USD', 'en-US', '$0.00'],
    [5n, 'USD', 'en-US', '$0.05'],
  ] as const)('(%s, %s, %s) → %s', (minor, currency, locale, expected) => {
    expect(plain(formatMoney(minor, currency, locale))).toBe(expected)
  })

  it('formats negatives', () => {
    expect(formatMoney(-2450n, 'USD', 'en-US')).toBe('-$24.50')
    expect(plain(formatMoney(-2450n, 'EUR', 'de-DE'))).toBe('-24,50 €')
  })

  it('keeps every digit of values far beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatMoney(1234567890123456789n, 'USD', 'en-US')).toBe(
      '$12,345,678,901,234,567.89',
    )
    // Number(…) would print 9,007,199,254,740,992 for 2^53 + 1.
    expect(formatMoney(9007199254740993n, 'JPY', 'en-US')).toBe(
      '¥9,007,199,254,740,993',
    )
  })

  it('supports other currency displays', () => {
    expect(
      plain(formatMoney(2450n, 'USD', 'en-US', { currencyDisplay: 'code' })),
    ).toBe('USD 24.50')
  })

  it('shows exactly the ISO digits and never rounds (property)', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 24n), max: 10n ** 24n }),
        fc.constantFrom(...SUPPORTED_CURRENCIES),
        (minor, currency) => {
          // en-US with the code: digits are only 0-9, "," and ".".
          const text = formatMoney(minor, currency, 'en-US', {
            currencyDisplay: 'code',
          })
          const digits = text.replace(/[^0-9.]/g, '')
          const [whole, fraction = ''] = digits.split('.')
          expect(fraction.length).toBe(minorUnits(currency))
          const abs = minor < 0n ? -minor : minor
          expect(BigInt(whole + fraction)).toBe(abs)
          expect(text.startsWith('-')).toBe(minor < 0n)
        },
      ),
    )
  })
})
