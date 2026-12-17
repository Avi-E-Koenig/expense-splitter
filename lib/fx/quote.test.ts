import {
  convertAt,
  noPaymentFits,
  manualRateMessage,
  parseFxPair,
  rateError,
  rateView,
  storedRate,
  keptIsDirect,
  onwardRate,
  type KeptRate,
  type QuoteState,
} from './quote'

const UPDATED = '2026-12-16T00:00:01+00:00'
const NEXT = '2026-12-17T00:00:01+00:00'
const pair = {
  rate: '0.0067',
  provider_updated_at: UPDATED,
  next_update_at: NEXT,
}

const ready = (checkedAt: string, rate = '0.0067'): QuoteState => ({
  kind: 'ready',
  quote: {
    rate,
    providerUpdatedAt: new Date(UPDATED),
    nextUpdateAt: new Date(NEXT),
  },
  checkedAt: new Date(checkedAt),
})
const FRESH = ready('2026-12-16T03:00:00Z')
// The next update + the 3 h grace has passed.
const STALE = ready('2026-12-17T03:00:02Z')

describe('parseFxPair', () => {
  it('reads fx_pair’s answer', () => {
    expect(parseFxPair(pair)).toEqual({
      rate: '0.0067',
      providerUpdatedAt: new Date(UPDATED),
      nextUpdateAt: new Date(NEXT),
    })
  })

  it.each([
    ['null (no pair)', null],
    ['a number rate', { ...pair, rate: 0.0067 }],
    ['a zero rate', { ...pair, rate: '0' }],
    ['13 decimals', { ...pair, rate: '0.0000000000001' }],
    ['above 1e9', { ...pair, rate: '1000000001' }],
    ['a bad time', { ...pair, provider_updated_at: 'soon' }],
    ['no next update', { rate: '1.1', provider_updated_at: UPDATED }],
  ])('treats %s as no market rate', (_, value) => {
    expect(parseFxPair(value)).toBeNull()
  })

  it('accepts exactly 1e9 (the stored domain)', () => {
    expect(parseFxPair({ ...pair, rate: '1000000000' })?.rate).toBe(
      '1000000000',
    )
  })
})

describe('convertAt', () => {
  it('converts once, half-even, across minor units', () => {
    // ¥2,400 at 0.0067 = $16.08
    expect(convertAt(2400n, '0.0067', 'JPY', 'USD')).toBe(1608n)
    // 250 minor at 0.01 = 2.5 → 2 (the tie goes to even)
    expect(convertAt(250n, '0.01', 'EUR', 'USD')).toBe(2n)
    expect(convertAt(350n, '0.01', 'EUR', 'USD')).toBe(4n)
    // KWD (3) → JPY (0)
    expect(convertAt(1500n, '500', 'KWD', 'JPY')).toBe(750n)
  })

  it('takes a stored 1e9 rate', () => {
    expect(storedRate('1000000000')).toEqual({ num: 1000000000n, den: 1n })
    expect(convertAt(1n, '1000000000', 'USD', 'EUR')).toBe(1000000000n)
  })

  it('is null when the result leaves one transaction’s range', () => {
    expect(convertAt(999999999999999n, '2', 'USD', 'EUR')).toBeNull()
  })

  it('refuses a rate outside the stored domain', () => {
    expect(() => storedRate('0')).toThrow()
    expect(convertAt(100n, 'abc', 'USD', 'EUR')).toBeNull()
  })
})

describe('manualRateMessage', () => {
  it.each([
    ['TOO_MANY_DECIMALS', /12 decimal places/],
    ['TOO_LONG', /9 digits/],
    ['RATE_NOT_POSITIVE', /more than zero/],
    ['INVALID_DECIMAL', /like 0\.0067/],
    [null, /like 0\.0067/],
  ])('%s', (code, text) => {
    expect(manualRateMessage(code)).toMatch(text)
  })
})

describe('rateView', () => {
  const view = (over: Partial<Parameters<typeof rateView>[0]> = {}) =>
    rateView({
      from: 'JPY',
      to: 'USD',
      minor: 2400n,
      manualText: '',
      quote: FRESH,
      ...over,
    })

  it('is identity for the group’s own currency', () => {
    expect(view({ from: 'USD' })).toEqual({ kind: 'identity' })
    expect(rateError(view({ from: 'USD' }))).toBeNull()
  })

  it('converts with a fresh market rate', () => {
    expect(view()).toMatchObject({
      kind: 'foreign',
      status: 'fresh',
      manual: null,
      rate: '0.0067',
      converted: 1608n,
    })
  })

  it('marks a stale pair stale and still uses it', () => {
    const v = view({ quote: STALE })
    expect(v).toMatchObject({
      status: 'stale',
      rate: '0.0067',
      converted: 1608n,
    })
    expect(rateError(v)).toBeNull()
  })

  it('requires a rate when the market has none', () => {
    const v = view({ quote: { kind: 'missing' } })
    expect(v).toMatchObject({ status: 'missing', rate: null, converted: null })
    expect(rateError(v)).toMatch(/no market rate/)
    expect(
      rateError(view({ quote: { kind: 'missing' }, manualText: '0.007' })),
    ).toBeNull()
  })

  it('does not block while loading or after a failed read', () => {
    for (const quote of [{ kind: 'loading' }, { kind: 'error' }] as const) {
      const v = view({ quote })
      expect(v).toMatchObject({ status: 'unknown', rate: null })
      expect(rateError(v)).toBeNull()
    }
  })

  it('uses a valid manual rate, canonical, over the market', () => {
    const v = view({ manualText: '0.00700' })
    expect(v).toMatchObject({
      rate: '0.007',
      converted: 1680n,
      manual: { canonical: '0.007', error: null, farFromMarket: false },
    })
  })

  it('refuses a rate with spaces, as the RPC does (§3), not trimmed', () => {
    for (const text of [' 0.5 ', ' 0.007', '0.007 ', '\t0.007']) {
      const v = view({ manualText: text })
      expect(v).toMatchObject({ rate: null, converted: null })
      expect(rateError(v)).toMatch(/like 0\.0067/)
    }
  })

  const far = (manualText: string, market = '0.0067') => {
    const v = view({
      manualText,
      quote: ready('2026-12-16T03:00:00Z', market),
    })
    expect(rateError(v)).toBeNull() // advice only, never a block
    return v.kind === 'foreign' && v.manual?.farFromMarket
  }

  it('warns, without blocking, beyond 0.01×–100× of market; the bounds don’t', () => {
    expect(far('0.67')).toBe(false) // exactly 100×
    expect(far('0.670000000001')).toBe(true)
    expect(far('0.000067')).toBe(false) // exactly 0.01×
    expect(far('0.000066999999')).toBe(true)
  })

  it('compares against a market rate at the inclusive 1e9 max', () => {
    // 1e9 is a stored rate but not an enterable one: compared exactly.
    expect(far('10000000', '1000000000')).toBe(false) // exactly 0.01×
    expect(far('9999999.999999999999', '1000000000')).toBe(true)
    expect(far('999999999', '1000000000')).toBe(false)
    expect(far('0.5', '1000000000')).toBe(true)
  })

  it('refuses a malformed manual rate with its reason', () => {
    for (const [text, reason] of [
      ['.5', /like 0\.0067/],
      ['0', /more than zero/],
      ['0.0000000000001', /12 decimal/],
      ['1000000000', /9 digits/],
    ] as const) {
      const v = view({ manualText: text })
      expect(v).toMatchObject({ rate: null, converted: null })
      expect(rateError(v)).toMatch(reason)
    }
  })

  it('gives 0 for an amount that converts to nothing', () => {
    expect(view({ minor: 1n, manualText: '0.001' })).toMatchObject({
      converted: 0n,
    })
  })
})

describe('noPaymentFits (money.max_original’s question)', () => {
  it('is true only when no positive payment converts within the cap', () => {
    expect(noPaymentFits(1n, '2', 'EUR', 'USD')).toBe(true) // €0.01 → $0.02
    expect(noPaymentFits(1n, '1.5', 'EUR', 'USD')).toBe(true) // 1.5 → 2
    expect(noPaymentFits(1n, '1.4', 'EUR', 'USD')).toBe(false) // 1.4 → 1
    expect(noPaymentFits(2n, '2', 'EUR', 'USD')).toBe(false)
  })

  it('looks past amounts that round to 0 alone (§6)', () => {
    // At 0.01 a cent of EUR is 0 cents, but 50 → 0.5 → 0 and 51 → 1: fits.
    expect(noPaymentFits(1n, '0.01', 'EUR', 'USD')).toBe(false)
    // KWD→JPY at the 1e9 max rate: one fils is ¥1,000,000, over ¥1.
    expect(noPaymentFits(1n, '1000000000', 'KWD', 'JPY')).toBe(true)
  })
})

describe('rateView with an edit’s saved rate (#165)', () => {
  const kept: KeptRate = {
    currency: 'JPY',
    rate: '0.007',
    quote: 'USD',
    source: 'manual',
    providerTs: null,
    staleAtSave: false,
    onward: { num: 1n, den: 1n },
    sameEpoch: true,
  }
  const view = (over: Partial<Parameters<typeof rateView>[0]> = {}) =>
    rateView({
      from: 'JPY',
      to: 'USD',
      minor: 2400n,
      manualText: '',
      quote: FRESH,
      kept,
      ...over,
    })

  it('keeps it while the currency is its own and nothing is typed, whatever the market', () => {
    for (const quote of [
      FRESH,
      STALE,
      { kind: 'missing' } as const,
      { kind: 'error' } as const,
    ]) {
      const v = view({ quote })
      expect(v).toMatchObject({
        kind: 'foreign',
        status: 'kept',
        kept,
        manual: null,
        rate: '0.007',
        converted: 1680n,
      })
      expect(rateError(v)).toBeNull()
    }
  })

  it('a typed rate wins; the saved one stays what clearing it goes back to', () => {
    const v = view({ manualText: '0.008', quote: { kind: 'missing' } })
    expect(v).toMatchObject({
      status: 'missing',
      kept,
      rate: '0.008',
      converted: 1920n,
    })
    expect(rateError(v)).toBeNull()
    expect(rateError(view({ manualText: '.5' }))).toMatch(/Enter a rate/)
  })

  it('another currency is resolved afresh: no saved rate', () => {
    const v = view({
      from: 'EUR',
      minor: 1000n,
      quote: ready('2026-12-16T03:00:00Z', '1.25'),
    })
    expect(v).toMatchObject({ status: 'fresh', rate: '1.25' })
    expect(v).not.toHaveProperty('kept')
    expect(view({ from: 'USD' })).toEqual({ kind: 'identity' })
    expect(
      rateError(view({ from: 'EUR', quote: { kind: 'missing' } })),
    ).toMatch(/no market rate/)
  })

  it('against a former group currency with an unknown chain (#20): no rate to today’s, nothing converted', () => {
    expect(
      view({
        kept: { ...kept, quote: 'GBP', onward: null, sameEpoch: false },
      }),
    ).toMatchObject({
      status: 'kept',
      rate: null,
      converted: null,
    })
  })

  it('a round trip (USD→EUR→USD) composes even though the codes match, with nonreciprocal rates', () => {
    // ¥2,400 at 0.007 = $16.80 stored at epoch 0; × 0.9 × 1.2 = 1.08.
    const onward = onwardRate(
      [
        { epoch: 2, rate: '1.2' },
        { epoch: 1, rate: '0.9' },
      ],
      0,
      2,
    )
    const v = view({ kept: { ...kept, onward, sameEpoch: false } })
    expect(v).toMatchObject({
      status: 'kept',
      rate: null,
      stored: 1680n,
      converted: 1814n, // 1814.4, half-even
    })
    expect(rateError(v)).toBeNull()
  })

  it('an exact-reciprocal round trip (USD→EUR 0.8, back at 1.25) is still a currency change, though the product is 1 (#173)', () => {
    const onward = onwardRate(
      [
        { epoch: 2, rate: '1.25' },
        { epoch: 1, rate: '0.8' },
      ],
      0,
      2,
    )
    expect(onward).toEqual({ num: 1n, den: 1n })
    const k = { ...kept, onward, sameEpoch: false }
    expect(keptIsDirect(k, 'USD')).toBe(false)
    expect(view({ kept: k })).toMatchObject({
      status: 'kept',
      rate: null,
      stored: 1680n,
      converted: 1680n,
    })
  })

  it('onwardRate: 1 for the same epoch, null for a missing step', () => {
    expect(onwardRate([], 3, 3)).toEqual({ num: 1n, den: 1n })
    expect(onwardRate([{ epoch: 2, rate: '1.2' }], 0, 2)).toBeNull()
    expect(onwardRate([], 2, 1)).toBeNull()
  })
})
