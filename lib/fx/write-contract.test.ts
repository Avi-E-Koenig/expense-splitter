import { hasValidFx, isStoredRate, manualRateArgShape } from './write-contract'

const fx = {
  fx_rate: '1.25',
  fx_source: 'market',
  fx_provider_ts: '2026-12-16T00:00:00+00:00',
  fx_stale_at_save: true,
}

describe('manualRateArgShape', () => {
  it('absent → 0, a string → 1, anything else → null', () => {
    expect(manualRateArgShape({})).toBe(0)
    expect(manualRateArgShape({ p_manual_rate: '0.5' })).toBe(1)
    expect(manualRateArgShape({ p_manual_rate: null })).toBeNull()
    expect(manualRateArgShape({ p_manual_rate: 0.5 })).toBeNull()
    expect(manualRateArgShape({ p_manual_rate: undefined })).toBeNull()
  })

  it('an inherited key is not the argument', () => {
    const a = Object.create({ p_manual_rate: '1' }) as Record<string, unknown>
    expect(manualRateArgShape(a)).toBe(0)
  })
})

describe('isStoredRate', () => {
  it.each([
    '1',
    '0.000000000001',
    '1000000000',
    '1.25',
    '999999999.999999999999',
  ])('accepts %s', (v) => expect(isStoredRate(v)).toBe(true))
  it.each([
    '0',
    '-1',
    '-0',
    '1000000000.000000000001',
    '0.0000000000001',
    '1e3',
    '.5',
    '',
    1.25,
    null,
  ])('refuses %j', (v) => expect(isStoredRate(v)).toBe(false))
})

describe('hasValidFx', () => {
  it('all four fields, well formed', () => {
    expect(hasValidFx(fx)).toBe(true)
    expect(
      hasValidFx({
        ...fx,
        fx_source: 'manual',
        fx_provider_ts: null,
        fx_stale_at_save: false,
      }),
    ).toBe(true)
  })

  it('none at all: a receipt from before #12', () => {
    expect(hasValidFx({ expense_id: 'x' })).toBe(true)
  })

  it('refuses some but not all', () => {
    const { fx_stale_at_save, ...partial } = fx
    void fx_stale_at_save
    expect(hasValidFx(partial)).toBe(false)
  })

  it.each([
    ['a rate out of domain', { fx_rate: '0' }],
    ['a numeric rate', { fx_rate: 1.25 }],
    ['an unknown source', { fx_source: 'client' }],
    ['a bad time', { fx_provider_ts: 'yesterday' }],
    ['a string flag', { fx_stale_at_save: 'true' }],
    ['a stale manual rate', { fx_source: 'manual' }],
    ['stale without a provider time', { fx_provider_ts: null }],
  ])('refuses %s', (_label, over) => {
    expect(hasValidFx({ ...fx, ...over })).toBe(false)
  })
})
