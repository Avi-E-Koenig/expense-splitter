import { convertMinor, parseRate } from '../money/convert'
import { SUPPORTED_CURRENCIES } from '../money/currencies'
import { formatRate } from './display'
import { validateManualRate } from './manual'
import { IDENTITY_RATE, identityRate, pairRateStatus } from './pair'

const now = new Date('2026-12-15T12:00:00Z')

describe('same-currency pairs', () => {
  it('use exactly 1, with no snapshot and no manual rate', () => {
    for (const code of SUPPORTED_CURRENCIES) {
      expect(identityRate(code, code)).toBe('1')
      expect(pairRateStatus(code, code, null, now)).toBe('identity')
      expect(convertMinor(123_456n, parseRate(IDENTITY_RATE), code, code)).toBe(
        123_456n,
      )
    }
  })

  it('other pairs need a rate: missing without a snapshot', () => {
    expect(identityRate('USD', 'EUR')).toBeNull()
    expect(pairRateStatus('USD', 'EUR', null, now)).toBe('missing')
  })

  it('refuses unsupported codes', () => {
    expect(() => identityRate('USD', 'XXX' as never)).toThrow()
  })
})

describe('the rate domains: > 0, ≤ 12 decimals, ≤ 1e9 stored, < 1e9 typed', () => {
  const display = (rate: string) => () => formatRate('USD', 'EUR', rate)
  const manual = (rate: string) => () => validateManualRate(rate)

  it.each([
    ['the smallest', '0.000000000001'],
    ['the largest', '999999999.999999999999'],
  ])('accepts %s in display and manual entry', (_, rate) => {
    expect(display(rate)).not.toThrow()
    expect(manual(rate)).not.toThrow()
  })

  it.each([
    ['zero', '0'],
    ['13 decimals', '0.0000000000001'],
    ['above 1e9', '1000000000.000000000001'],
    ['negative', '-1'],
  ])('rejects %s in display and manual entry', (_, rate) => {
    expect(display(rate)).toThrow()
    expect(manual(rate)).toThrow()
  })

  // docs/fx.md §3, Rate domains: a server rate may be exactly 1e9 (the
  // stored domain, which display shows); a typed one must stay below it.
  it('shows 1e9 from the server, refuses it as a manual rate', () => {
    expect(display('1000000000')).not.toThrow()
    expect(manual('1000000000')).toThrow()
  })
})
