import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { allocate } from '@/lib/money/allocate'
import {
  SHARES_MAX,
  SPLIT_TYPES,
  editSplitArgs,
  canonicalSplit,
  isSplitType,
  splitArgs,
  splitArgsShape,
  splitInputFromSnapshot,
  splitRefusal,
  splitTypesOf,
  splitWeights,
  type SplitRow,
  SplitError,
  inputValueOfWire,
} from './split-contract'

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const rows = (values: string[]): SplitRow[] =>
  values.map((value, i) => ({ id: id(i + 1), order: i, value }))
const code = (f: () => unknown) => {
  try {
    f()
  } catch (e) {
    return (e as { code?: string }).code
  }
  return 'none'
}

describe('splitArgs', () => {
  it('sends nothing extra for an equal split, so the request (and its hash) is unchanged', () => {
    expect(splitArgs('equal', rows(['', '']))).toEqual({})
  })

  it('sends the type and values parallel to the participants, in their order', () => {
    expect(splitArgs('shares', rows(['2', '0', '1']))).toEqual({
      p_split_type: 'shares',
      p_split_values: ['2', '0', '1'],
    })
  })
})

describe('editSplitArgs: update_expense always names the split type', () => {
  it("sends 'equal' explicitly, with no values (it may convert a non-equal expense)", () => {
    expect(editSplitArgs('equal', rows(['', '']))).toEqual({
      p_split_type: 'equal',
    })
  })

  it('sends a non-equal type with its values, like a save', () => {
    expect(editSplitArgs('percentage', rows(['60', '40']))).toEqual({
      p_split_type: 'percentage',
      p_split_values: ['60', '40'],
    })
  })

  it('never leaves the type out, for any type', () => {
    for (const type of SPLIT_TYPES) {
      expect(editSplitArgs(type, rows(['1', '1'])).p_split_type).toBe(type)
    }
  })
})

describe('splitWeights: the server checks, in the server order', () => {
  it('exact: minor units, $0 allowed, must sum to the amount', () => {
    expect(
      splitWeights('exact', 5000n, rows(['0', '2500', '2500'])).map(
        (p) => p.weight,
      ),
    ).toEqual([0n, 2500n, 2500n])
    expect(
      code(() => splitWeights('exact', 5000n, rows(['2500', '2400']))),
    ).toBe('EXACT_SUM_MISMATCH')
    for (const bad of ['', '-1', '01', '1.5', '1e3', ' 1', '1000000000000000'])
      expect(
        code(() => splitWeights('exact', 5000n, rows([bad, '5000']))),
      ).toBe('SPLIT_VALUES_INVALID')
  })

  it('percentage: 2 dp, exactly 10000 bp, 0% allowed', () => {
    expect(
      splitWeights('percentage', 100n, rows(['33.33', '66.67', '0'])).map(
        (p) => p.weight,
      ),
    ).toEqual([3333n, 6667n, 0n])
    expect(
      code(() => splitWeights('percentage', 100n, rows(['50', '45']))),
    ).toBe('PERCENT_NOT_100')
    expect(
      code(() => splitWeights('percentage', 100n, rows(['50', '49.999']))),
    ).toBe('SPLIT_VALUES_INVALID')
  })

  it('shares: whole numbers 0..1000, at least one non-zero', () => {
    expect(SHARES_MAX).toBe(1000n)
    expect(
      splitWeights('shares', 100n, rows(['2', '0', '1000'])).map(
        (p) => p.weight,
      ),
    ).toEqual([2n, 0n, 1000n])
    expect(code(() => splitWeights('shares', 100n, rows(['1001', '1'])))).toBe(
      'SPLIT_VALUES_INVALID',
    )
    expect(code(() => splitWeights('shares', 100n, rows(['1.5', '1'])))).toBe(
      'SPLIT_VALUES_INVALID',
    )
    expect(code(() => splitWeights('shares', 100n, rows(['0', '0'])))).toBe(
      'ZERO_TOTAL_WEIGHT',
    )
  })

  it('exact amounts come back unchanged from allocate, whatever the payer', () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 0n, max: 10n ** 12n }), {
          minLength: 1,
          maxLength: 20,
        }),
        fc.nat(19),
        (amounts, payer) => {
          fc.pre(amounts.some((a) => a > 0n))
          const total = amounts.reduce((s, a) => s + a, 0n)
          const parts = splitWeights('exact', total, rows(amounts.map(String)))
          const out = allocate(total, parts, id((payer % amounts.length) + 1))
          amounts.forEach((a, i) => expect(out.get(id(i + 1))).toBe(a))
        },
      ),
    )
  })
})

describe('splitTypesOf: the gate', () => {
  it('reads capabilities.split_types; absent or odd means equal only', () => {
    expect(
      splitTypesOf({
        capabilities: {
          ledger_edit: true,
          split_types: ['shares', 'equal', 'exact', 'percentage', 'thirds'],
        },
      }),
    ).toEqual(['equal', 'exact', 'percentage', 'shares'])
    expect(splitTypesOf({})).toEqual(['equal'])
    expect(splitTypesOf({ capabilities: { ledger_edit: true } })).toEqual([
      'equal',
    ])
    expect(splitTypesOf({ capabilities: { split_types: 'all' } })).toEqual([
      'equal',
    ])
    expect(splitTypesOf({ capabilities: { split_types: ['shares'] } })).toEqual(
      ['equal'],
    )
  })
})

describe('canonicalSplit: what the request hash covers', () => {
  const [A, B, C] = [id(1), id(2), id(3)]
  it('an equivalent reordering (each value moves with its member) is the same', () => {
    expect(canonicalSplit('shares', [C, A, B], ['3', '1', '2'])).toEqual(
      canonicalSplit('shares', [A, B, C], ['1', '2', '3']),
    )
    expect(canonicalSplit('shares', [B, C, A], ['2', '3', '1'])).toEqual({
      participants: [A, B, C],
      split_values: ['1', '2', '3'],
    })
  })
  it('moving values between members is different, even with the same multiset', () => {
    expect(canonicalSplit('shares', [A, B, C], ['2', '1', '3'])).not.toEqual(
      canonicalSplit('shares', [A, B, C], ['1', '2', '3']),
    )
    // Reordered ids with the values left in place: a swap, not the same.
    expect(canonicalSplit('shares', [B, A, C], ['1', '2', '3'])).not.toEqual(
      canonicalSplit('shares', [A, B, C], ['1', '2', '3']),
    )
  })
  // The orchestrator's #10 decision: the hash covers each value's weight as
  // an integer string, so a retry that only reformats a value replays.
  it('hashes weights, not text: "33.3" and "33.30" are the same request', () => {
    const typed = canonicalSplit(
      'percentage',
      [A, B, C],
      ['33.3', '33.35', '33.35'],
    )
    const padded = canonicalSplit(
      'percentage',
      [A, B, C],
      ['33.30', '33.35', '33.35'],
    )
    expect(typed).toEqual(padded)
    expect(typed.split_values).toEqual(['3330', '3335', '3335'])
    expect(canonicalSplit('percentage', [A, B], ['100', '0'])).toEqual(
      canonicalSplit('percentage', [A, B], ['100.00', '0.0']),
    )
  })
  it('exact is minor units and shares a count, each as its integer string', () => {
    expect(canonicalSplit('exact', [B, A], ['1250', '0']).split_values).toEqual(
      ['0', '1250'],
    )
    expect(
      canonicalSplit('shares', [A, B], ['2', '1000']).split_values,
    ).toEqual(['2', '1000'])
  })
  it('equal has no values', () => {
    expect(canonicalSplit('equal', [B, A], ['', ''])).toEqual({
      participants: [A, B],
      split_values: [],
    })
  })
  it('refuses a value the server would refuse, naming the member', () => {
    expect(() =>
      canonicalSplit('percentage', [A, B], ['50', '50.001']),
    ).toThrow(
      expect.objectContaining({ code: 'SPLIT_VALUES_INVALID', detail: B }),
    )
    expect(() => canonicalSplit('exact', [A], ['01'])).toThrow(SplitError)
    expect(() => canonicalSplit('shares', [A], ['1001'])).toThrow(SplitError)
  })
})

describe('canonicalSplit: GPT round 1 on #103', () => {
  const [A, B, C] = [id(1), id(2), id(3)]
  // Letters, so case matters: "a…" sorts after "B…" in code units.
  const X = 'abcdef00-0000-4000-8000-000000000001'
  const Y = 'BBCDEF00-0000-4000-8000-000000000002'

  it("a percentage over 100 is the member's own bad value, not a total", () => {
    expect(() => canonicalSplit('percentage', [A, B], ['100.01', '0'])).toThrow(
      expect.objectContaining({ code: 'SPLIT_VALUES_INVALID', detail: A }),
    )
    expect(() =>
      splitWeights('percentage', 100n, rows(['0', '100.01'])),
    ).toThrow(
      expect.objectContaining({ code: 'SPLIT_VALUES_INVALID', detail: id(2) }),
    )
  })

  it('values and participants must be the same length', () => {
    for (const values of [['1'], ['1', '2', '3']]) {
      expect(() => canonicalSplit('shares', [A, B], values)).toThrow(
        expect.objectContaining({
          code: 'SPLIT_VALUES_INVALID',
          detail: 'length',
        }),
      )
    }
  })

  it('ids are compared lower-case, as Postgres prints a uuid', () => {
    expect(canonicalSplit('shares', [Y, X], ['2', '1'])).toEqual({
      participants: [X, Y.toLowerCase()],
      split_values: ['1', '2'],
    })
    expect(canonicalSplit('shares', [Y, X], ['2', '1'])).toEqual(
      canonicalSplit('shares', [X, Y.toLowerCase()], ['1', '2']),
    )
  })

  it('refuses a participant listed twice, in any case', () => {
    for (const ids of [
      [A, A],
      [X, X.toUpperCase()],
    ]) {
      expect(() => canonicalSplit('shares', ids, ['1', '1'])).toThrow(
        expect.objectContaining({
          code: 'PARTICIPANTS_INVALID',
          detail: 'duplicate',
        }),
      )
    }
    // Before the split: a duplicate wins over a length mismatch.
    expect(() => canonicalSplit('shares', [A, A], ['1'])).toThrow(
      expect.objectContaining({ code: 'PARTICIPANTS_INVALID' }),
    )
    expect(() => canonicalSplit('equal', [A, A], ['', ''])).toThrow(
      expect.objectContaining({ code: 'PARTICIPANTS_INVALID' }),
    )
  })

  it('with several bad values, names the first in input order, as splitWeights does', () => {
    const ids = [C, A, B]
    const values = ['x', 'y', '1']
    expect(() => canonicalSplit('shares', ids, values)).toThrow(
      expect.objectContaining({ detail: C }),
    )
    const sameRows = ids.map((i, n) => ({ id: i, order: n, value: values[n]! }))
    expect(() => splitWeights('shares', 0n, sameRows)).toThrow(
      expect.objectContaining({ detail: C }),
    )
  })
})

describe('splitArgsShape', () => {
  const base = { p_participant_ids: [id(1), id(2)] }
  it('equal (no keys) or a full non-equal pair', () => {
    expect(splitArgsShape(base)).toBe(0)
    expect(
      splitArgsShape({
        ...base,
        p_split_type: 'shares',
        p_split_values: ['1', '2'],
      }),
    ).toBe(2)
  })
  it('refuses half a pair, equal sent explicitly, a length mismatch or non-strings', () => {
    expect(splitArgsShape({ ...base, p_split_type: 'shares' })).toBeNull()
    expect(splitArgsShape({ ...base, p_split_values: ['1', '2'] })).toBeNull()
    expect(
      splitArgsShape({
        ...base,
        p_split_type: 'equal',
        p_split_values: ['', ''],
      }),
    ).toBeNull()
    expect(
      splitArgsShape({
        ...base,
        p_split_type: 'shares',
        p_split_values: ['1'],
      }),
    ).toBeNull()
    expect(
      splitArgsShape({
        ...base,
        p_split_type: 'shares',
        p_split_values: [1, 2],
      }),
    ).toBeNull()
    expect(
      splitArgsShape({
        ...base,
        p_split_type: 'thirds',
        p_split_values: ['1', '2'],
      }),
    ).toBeNull()
  })
})

describe('splitRefusal', () => {
  it('maps each new error code to a field and a message', () => {
    expect(
      splitRefusal({ message: 'PERCENT_NOT_100', details: '9500' }),
    ).toEqual({ field: 'split', code: 'PERCENT_NOT_100', detail: '9500' })
    expect(
      splitRefusal({ message: 'SPLIT_VALUES_INVALID', details: id(2) }),
    ).toEqual({ field: 'split', code: 'SPLIT_VALUES_INVALID', detail: id(2) })
    expect(splitRefusal({ message: 'NOT_A_MEMBER' })).toBeNull()
  })
})

describe('splitInputFromSnapshot: rebuilds what was typed', () => {
  it('exact (stored in major units) → the form string; percent and shares as typed', () => {
    expect(splitInputFromSnapshot('exact', '12.50', 'USD')).toBe('12.50')
    expect(splitInputFromSnapshot('exact', '12.5', 'USD')).toBe('12.50')
    expect(splitInputFromSnapshot('exact', '0.0', 'USD')).toBe('0.00')
    expect(splitInputFromSnapshot('exact', '35000', 'JPY')).toBe('35000')
    expect(splitInputFromSnapshot('percentage', '30', 'USD')).toBe('30')
    expect(splitInputFromSnapshot('percentage', '33.330', 'USD')).toBe('33.33')
    expect(splitInputFromSnapshot('shares', '2', 'USD')).toBe('2')
    expect(splitInputFromSnapshot('equal', null, 'USD')).toBe('')
    expect(splitInputFromSnapshot('shares', null, 'USD')).toBeNull()
    expect(splitInputFromSnapshot('shares', 'x', 'USD')).toBeNull()
  })

  it('knows its split types', () => {
    expect(['equal', 'exact', 'percentage', 'shares'].every(isSplitType)).toBe(
      true,
    )
    expect(isSplitType('percent')).toBe(false)
  })
})

describe('inputValueOfWire: a sent value as the snapshot stores it', () => {
  it.each([
    ['exact', '0', 'USD', '0.00'],
    ['exact', '7', 'USD', '0.07'],
    ['exact', '1000', 'USD', '10.00'],
    ['exact', '0', 'JPY', '0'],
    ['exact', '250', 'JPY', '250'],
    ['percentage', '0', 'USD', '0'],
    ['percentage', '33.30', 'USD', '33.3'],
    ['percentage', '100', 'USD', '100'],
    ['shares', '0', 'USD', '0'],
    ['shares', '2', 'USD', '2'],
  ] as const)('%s %j (%s) → %j', (type, wire, currency, want) => {
    const got = inputValueOfWire(type, wire, currency)
    expect(got).toBe(want)
    // And the editor reads it back (a blank or leading zero once didn't).
    expect(splitInputFromSnapshot(type, got, currency)).toBe(want)
  })

  it('throws on a value the server refuses', () => {
    expect(() => inputValueOfWire('shares', '1001', 'USD')).toThrow()
    expect(() => inputValueOfWire('percentage', '100.5', 'USD')).toThrow()
    expect(() => inputValueOfWire('exact', '', 'USD')).toThrow()
  })
})
