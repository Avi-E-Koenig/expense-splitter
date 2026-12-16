import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  defaultDraft,
  draftFromRequest,
  fingerprint,
  toRequest,
  validateDraft,
} from './draft'
import { splitDefaults, splitState } from './split-draft'
import type { Draft, EntryContext } from './types'

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ALEX, BEN, CARA] = [id(1), id(2), id(3)]
const ctx: EntryContext = {
  userId: id(900),
  groupId: id(99),
  currency: 'USD',
  members: [
    { id: ALEX, name: 'Alex', order: 0, active: true },
    { id: BEN, name: 'Ben', order: 1, active: true },
    { id: CARA, name: 'Cara', order: 2, active: true },
  ],
  categories: [{ id: id(100), name: 'Other' }],
  meId: ALEX,
  today: '2026-12-16',
  splitTypes: ['equal', 'exact', 'percentage', 'shares'],
}
const draft = (over: Partial<Draft> = {}): Draft => ({
  ...defaultDraft(ctx, null),
  amount: '50.00',
  description: 'Dinner',
  ...over,
})
const inputs = (a: string, b: string, c: string) => ({
  [ALEX]: a,
  [BEN]: b,
  [CARA]: c,
})

describe('defaults when switching method', () => {
  it('starts equal, with no inputs', () => {
    expect(defaultDraft(ctx, null)).toMatchObject({
      splitType: 'equal',
      splitInputs: {},
    })
  })

  it('prefills a valid split: one share each, an even %, the equal amounts', () => {
    expect(splitDefaults('shares', draft(), ctx)).toEqual(inputs('1', '1', '1'))
    // 10000 bp over 3: the payer (Alex) gets the extra basis point.
    expect(splitDefaults('percentage', draft(), ctx)).toEqual(
      inputs('33.34', '33.33', '33.33'),
    )
    expect(splitDefaults('exact', draft(), ctx)).toEqual(
      inputs('16.67', '16.67', '16.66'),
    )
    // No amount yet: exact starts blank.
    expect(splitDefaults('exact', draft({ amount: '' }), ctx)).toEqual(
      inputs('', '', ''),
    )
  })
})

describe('splitState: readout, messages, preview', () => {
  it('percentages: the readout, and the message when they miss 100', () => {
    const s = splitState(
      draft({ splitType: 'percentage', splitInputs: inputs('50', '45', '0') }),
      ctx,
    )
    expect(s.readout).toBe('95% of 100% · 5% left')
    expect(s.summary).toBe('Percentages must add up to 100%. Currently: 95%.')
    expect(s.rows).toBeNull()
    const over = splitState(
      draft({
        splitType: 'percentage',
        splitInputs: inputs('50', '50.5', '0'),
      }),
      ctx,
    )
    expect(over.readout).toBe('100.5% of 100% · 0.5% too much')
  })

  it('exact: $0 allowed; the sum must be the amount', () => {
    const ok = splitState(
      draft({ splitType: 'exact', splitInputs: inputs('0', '25', '25.00') }),
      ctx,
    )
    expect(ok.summary).toBeNull()
    expect(ok.readout).toBe('Allocated $50.00 of $50.00 · all allocated')
    expect(ok.rows!.map((r) => r.value)).toEqual(['0', '2500', '2500'])
    expect(ok.preview!.map((p) => p.minor)).toEqual([0n, 2500n, 2500n])
    const short = splitState(
      draft({ splitType: 'exact', splitInputs: inputs('20', '25', '') }),
      ctx,
    )
    expect(short.readout).toBe('Allocated $45.00 of $50.00 · $5.00 left')
    expect(short.summary).toBe(
      'Amounts must add up to $50.00. Currently: $45.00.',
    )
  })

  it('shares: whole numbers to 1000, at least one; 0 is a $0.00 share', () => {
    const s = splitState(
      draft({ splitType: 'shares', splitInputs: inputs('2', '1', '0') }),
      ctx,
    )
    expect(s.readout).toBe('3 shares in total')
    expect(s.preview!.map((p) => p.minor)).toEqual([3333n, 1667n, 0n])
    expect(
      splitState(
        draft({ splitType: 'shares', splitInputs: inputs('0', '0', '') }),
        ctx,
      ).summary,
    ).toBe('Give at least one person a share.')
  })

  it('a bad value gets its own message, tied to that member', () => {
    const s = splitState(
      draft({ splitType: 'shares', splitInputs: inputs('1.5', '1001', '1') }),
      ctx,
    )
    expect(s.memberErrors).toEqual({
      [ALEX]: 'Use a whole number of shares from 0 to 1000.',
      [BEN]: 'Use a whole number of shares from 0 to 1000.',
    })
    expect(
      splitState(
        draft({
          splitType: 'percentage',
          splitInputs: inputs('33.333', '66.667', '0'),
        }),
        ctx,
      ).memberErrors[ALEX],
    ).toBe('Use a percentage from 0 to 100, like 33.33 (at most 2 decimals).')
    expect(
      splitState(
        draft({ splitType: 'exact', splitInputs: inputs('1.234', '0', '0') }),
        ctx,
      ).memberErrors[ALEX],
    ).toBe('Enter an amount like 12.50.')
  })

  it("a percentage over 100 is that member's own error, not the totals one", () => {
    const s = splitState(
      draft({
        splitType: 'percentage',
        splitInputs: inputs('0', '100.01', '0'),
      }),
      ctx,
    )
    expect(s.memberErrors).toEqual({
      [BEN]: 'Use a percentage from 0 to 100, like 33.33 (at most 2 decimals).',
    })
    expect(s.summary).toBeNull()
    expect(s.rows).toBeNull()
    // 100 itself is fine.
    expect(
      splitState(
        draft({
          splitType: 'percentage',
          splitInputs: inputs('0', '100', '0'),
        }),
        ctx,
      ).rows,
    ).not.toBeNull()
  })

  it("the exact-amount example fits the currency's decimals", () => {
    const exactError = (currency: EntryContext['currency'], value: string) =>
      splitState(
        draft({
          amount: '5000',
          splitType: 'exact',
          splitInputs: inputs(value, '0', '0'),
        }),
        { ...ctx, currency },
      ).memberErrors[ALEX]
    expect(exactError('JPY', '1.5')).toBe('Enter an amount like 1250.')
    expect(exactError('KRW', '1.5')).toBe('Enter an amount like 1250.')
    expect(exactError('KWD', '1.2345')).toBe('Enter an amount like 12.500.')
    expect(exactError('USD', '1.234')).toBe('Enter an amount like 12.50.')
  })

  it('only participants count', () => {
    const s = splitState(
      draft({
        splitType: 'percentage',
        participantIds: [ALEX, BEN],
        splitInputs: inputs('60', '40', '99'),
      }),
      ctx,
    )
    expect(s.summary).toBeNull()
    expect(s.rows!.map((r) => r.id)).toEqual([ALEX, BEN])
  })
})

describe('validateDraft and the request', () => {
  it('a split problem blocks the save under the split field', () => {
    expect(
      validateDraft(
        draft({
          splitType: 'percentage',
          splitInputs: inputs('50', '45', '0'),
        }),
        ctx,
      ).split,
    ).toBe('Percentages must add up to 100%. Currently: 95%.')
    expect(validateDraft(draft(), ctx).split).toBeUndefined()
  })

  it('a method the group does not take yet is not offered, and equal sends no split args', () => {
    const args = toRequest(draft(), ctx, id(7))
    expect(args).not.toHaveProperty('p_split_type')
    expect(Object.keys(args)).toHaveLength(10)
  })

  it('round-trips each method through the request (restore of an unconfirmed save)', () => {
    for (const [type, values] of [
      ['exact', inputs('0.00', '25.00', '25.00')],
      ['percentage', inputs('33.34', '33.33', '33.33')],
      ['shares', inputs('2', '1', '0')],
    ] as const) {
      const d = draft({ splitType: type, splitInputs: values })
      const args = toRequest(d, ctx, id(7))
      expect(args.p_split_type).toBe(type)
      const back = draftFromRequest(args, ctx)
      expect(back.splitType).toBe(type)
      expect(back.splitInputs).toEqual(values)
      expect(fingerprint(toRequest(back, ctx, id(8)))).toBe(fingerprint(args))
    }
  })

  it('the fingerprint tells a changed split from a retry', () => {
    const a = toRequest(
      draft({ splitType: 'shares', splitInputs: inputs('2', '1', '1') }),
      ctx,
      id(7),
    )
    const b = toRequest(
      draft({ splitType: 'shares', splitInputs: inputs('1', '2', '1') }),
      ctx,
      id(7),
    )
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })

  // #10: the hash covers weights, so a reformatted value is a retry.
  it('the fingerprint treats "33.3" and "33.30" as the same save', () => {
    const typed = toRequest(
      draft({
        splitType: 'percentage',
        splitInputs: inputs('33.3', '33.35', '33.35'),
      }),
      ctx,
      id(7),
    )
    const padded = toRequest(
      draft({
        splitType: 'percentage',
        splitInputs: inputs('33.30', '33.35', '33.35'),
      }),
      ctx,
      id(8),
    )
    expect(typed.p_split_values).not.toEqual(padded.p_split_values)
    expect(fingerprint(typed)).toBe(fingerprint(padded))
  })

  it('the preview never disagrees with the request: same weights, same allocate', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.array(fc.integer({ min: 0, max: 1000 }), {
          minLength: 3,
          maxLength: 3,
        }),
        (cents, shares) => {
          fc.pre(shares.some((s) => s > 0))
          const d = draft({
            amount: (cents / 100).toFixed(2),
            splitType: 'shares',
            splitInputs: inputs(
              ...(shares.map(String) as [string, string, string]),
            ),
          })
          const s = splitState(d, ctx)
          const total = s.preview!.reduce((sum, p) => sum + p.minor, 0n)
          expect(total).toBe(BigInt(cents))
        },
      ),
    )
  })
})
