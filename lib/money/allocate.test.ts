// allocate + the split-type reductions, specified test-first.
// Names follow issue #5's acceptance criteria. FM inputs: ./fixtures.ts.
import fc from 'fast-check'
import { allocate, compareLeftoverPriority } from './allocate'
import {
  coffeeRun,
  coolerAndIce,
  electricity,
  fushimiInari,
  gasDriverZero,
  izakayaShares,
  sushiPercent,
  type FmExpenseFixture,
} from './fixtures'
import {
  AllocationError,
  type AllocationErrorCode,
  type AllocationPart,
} from './types'
import {
  equalWeights,
  exactWeights,
  percentToBasisPoints,
  percentWeights,
  sharesWeights,
} from './weights'

// ---------------------------------------------------------------- helpers

function codeOf(fn: () => unknown): AllocationErrorCode | undefined {
  try {
    fn()
  } catch (error) {
    if (error instanceof AllocationError) return error.code
    throw error
  }
  return undefined
}

const asRecord = (result: Map<string, bigint>) => Object.fromEntries(result)
const sum = (values: Iterable<bigint>) => {
  let total = 0n
  for (const v of values) total += v
  return total
}
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const A = uuid(1)
const B = uuid(2)
const C = uuid(3)

/** Reduce a fixture's split to weights the way the app will. */
function partsOf(fixture: FmExpenseFixture): AllocationPart[] {
  const members = fixture.members
  switch (fixture.splitType) {
    case 'equal':
      return equalWeights(members)
    case 'shares':
      return sharesWeights(members.map((m) => ({ ...m, shares: m.shares! })))
    case 'percent':
      return percentWeights(members.map((m) => ({ ...m, percent: m.percent! })))
    case 'exact':
      return exactWeights(
        fixture.totalMinor,
        members.map((m) => ({ ...m, amountMinor: m.amountMinor! })),
      )
  }
}

// ------------------------------------------------------------- arbitraries

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/** 1–12 parts with unique lowercase UUIDs; total weight > 0n. */
const partsArb = fc
  .uniqueArray(fc.uuid(), { minLength: 1, maxLength: 12 })
  .chain((ids) =>
    fc.tuple(
      fc.constant(ids),
      fc.array(fc.bigInt({ min: 0n, max: 1000n }), {
        minLength: ids.length,
        maxLength: ids.length,
      }),
      // Small range so equal orders (and so id tie-breaks) happen often.
      fc.array(fc.nat({ max: 4 }), {
        minLength: ids.length,
        maxLength: ids.length,
      }),
    ),
  )
  .map(([ids, weights, orders]) =>
    ids.map((id, i) => ({ id, weight: weights[i], order: orders[i] })),
  )
  .filter((parts) => parts.some((p) => p.weight > 0n))

// Totals: small ones (many ties) and huge ones (past 2^53).
const totalArb = fc.oneof(
  fc.bigInt({ min: 0n, max: 100n }),
  fc.bigInt({ min: 0n, max: 10n ** 15n }),
  fc.bigInt({ min: MAX_SAFE, max: 10n ** 30n }),
)

/** A payer: one of the parts, someone outside the split, or nobody. */
const caseArb = fc
  .tuple(totalArb, partsArb)
  .chain(([total, parts]) =>
    fc.tuple(
      fc.constant(total),
      fc.constant(parts),
      fc.oneof(
        fc.constantFrom(...parts.map((p) => p.id)),
        fc.constant(uuid(0xfffff)),
        fc.constant(null),
      ),
    ),
  )

// The exact share of part p is total × w / W. Its "remainder" is the
// numerator of the fractional part, (total × w) mod W, all over the same W,
// so remainders compare as plain integers.
const remainderOf = (total: bigint, weight: bigint, totalWeight: bigint) =>
  (total * weight) % totalWeight
const totalWeightOf = (parts: readonly AllocationPart[]) =>
  sum(parts.map((p) => p.weight))

// ---------------------------------------------------------------- tests

describe('allocate: properties (fast-check)', () => {
  it('allocations sum to the total', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts, payer]) => {
        expect(sum(allocate(total, parts, payer).values())).toBe(total)
      }),
    )
  })

  it('every supplied part appears in the result, zero-weight parts get 0n', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts, payer]) => {
        const result = allocate(total, parts, payer)
        expect(result.size).toBe(parts.length)
        for (const p of parts) {
          expect(result.has(p.id)).toBe(true)
          expect(result.get(p.id)! >= 0n).toBe(true)
          if (p.weight === 0n) expect(result.get(p.id)).toBe(0n)
        }
      }),
    )
  })

  it('is deterministic, whatever the order of parts', () => {
    fc.assert(
      fc.property(
        caseArb.chain(([total, parts, payer]) =>
          fc.tuple(
            fc.constant(total),
            fc.constant(parts),
            fc.constant(payer),
            fc.shuffledSubarray(parts, {
              minLength: parts.length,
              maxLength: parts.length,
            }),
          ),
        ),
        ([total, parts, payer, shuffled]) => {
          // Same amount per id; Map iteration order is not compared.
          expect(asRecord(allocate(total, shuffled, payer))).toEqual(
            asRecord(allocate(total, parts, payer)),
          )
        },
      ),
    )
  })

  it('does not mutate its inputs', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts, payer]) => {
        const frozen = Object.freeze(parts.map((p) => Object.freeze({ ...p })))
        const before = structuredClone(frozen)
        allocate(total, frozen, payer) // frozen: a write would throw
        expect(frozen).toEqual(before)
      }),
    )
  })

  it('respects the largest-remainder quota: each part gets floor or floor + 1 of its exact share', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts, payer]) => {
        const result = allocate(total, parts, payer)
        const W = totalWeightOf(parts)
        for (const p of parts) {
          const floor = (total * p.weight) / W
          const got = result.get(p.id)!
          expect(got === floor || got === floor + 1n).toBe(true)
          // +1 only when the exact share was not already whole.
          if (got === floor + 1n) {
            expect(remainderOf(total, p.weight, W) > 0n).toBe(true)
          }
        }
      }),
    )
  })

  it('payer priority never overrides a larger remainder', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts, payer]) => {
        const result = allocate(total, parts, payer)
        const W = totalWeightOf(parts)
        const roundedUp = (p: AllocationPart) =>
          result.get(p.id)! > (total * p.weight) / W
        for (const up of parts.filter(roundedUp)) {
          for (const down of parts.filter((p) => !roundedUp(p))) {
            expect(
              remainderOf(total, up.weight, W) >=
                remainderOf(total, down.weight, W),
            ).toBe(true)
          }
        }
      }),
    )
  })

  it('honours the tie-break: remainder, then payer (weight > 0), then order, then id', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts, payer]) => {
        const result = allocate(total, parts, payer)
        const W = totalWeightOf(parts)
        const roundedUp = (p: AllocationPart) =>
          result.get(p.id)! > (total * p.weight) / W
        const isPayer = (p: AllocationPart) => p.id === payer && p.weight > 0n
        // For equal remainders, a part that got the unit must rank before
        // every part that did not.
        const ranksBefore = (a: AllocationPart, b: AllocationPart) => {
          if (isPayer(a) !== isPayer(b)) return isPayer(a)
          if (a.order !== b.order) return a.order < b.order
          return a.id < b.id
        }
        for (const up of parts.filter(roundedUp)) {
          for (const down of parts.filter((p) => !roundedUp(p))) {
            const rUp = remainderOf(total, up.weight, W)
            const rDown = remainderOf(total, down.weight, W)
            if (rUp === rDown) expect(ranksBefore(up, down)).toBe(true)
          }
        }
      }),
    )
  })

  it('an excluded or zero-weight payer gets no preference', () => {
    fc.assert(
      fc.property(caseArb, ([total, parts]) => {
        const withoutPayer = asRecord(allocate(total, parts, null))
        expect(asRecord(allocate(total, parts, uuid(0xfffff)))).toEqual(
          withoutPayer,
        )
        for (const p of parts.filter((q) => q.weight === 0n)) {
          expect(asRecord(allocate(total, parts, p.id))).toEqual(withoutPayer)
        }
      }),
    )
  })

  it('a zero total gives every part 0n', () => {
    fc.assert(
      fc.property(partsArb, (parts) => {
        for (const v of allocate(0n, parts, parts[0].id).values()) {
          expect(v).toBe(0n)
        }
      }),
    )
  })

  it('works for 0-, 2- and 3-decimal currencies', () => {
    const parts = equalWeights([
      { id: A, order: 0 },
      { id: B, order: 1 },
      { id: C, order: 2 },
    ])
    // ¥100 / 3, $1.00 / 3, 1.000 KWD / 3: same integers, any exponent.
    for (const total of [100n, 100n, 1000n]) {
      const result = allocate(total, parts, B)
      expect(sum(result.values())).toBe(total)
      expect(result.get(B)).toBe(total / 3n + 1n) // payer takes the unit
    }
  })

  it('amounts above Number.MAX_SAFE_INTEGER stay exact', () => {
    const total = MAX_SAFE + 2n // 9007199254740993, odd and not a double
    const result = allocate(
      total,
      equalWeights([
        { id: A, order: 0 },
        { id: B, order: 1 },
      ]),
      B,
    )
    expect(result.get(A)).toBe(4503599627370496n)
    expect(result.get(B)).toBe(4503599627370497n)
  })
})

describe('allocate: tie-break regressions (deterministic)', () => {
  const part = (id: string, order: number, weight = 1n) => ({
    id,
    order,
    weight,
  })

  it('the payer wins an equal-remainder tie', () => {
    // 100 / 3: remainders all equal; C is last by order and id but pays.
    const result = allocate(100n, [part(A, 0), part(B, 1), part(C, 2)], C)
    expect(asRecord(result)).toEqual({ [A]: 33n, [B]: 33n, [C]: 34n })
  })

  it('a larger remainder beats payer preference', () => {
    // 1 unit at 2:1 → exact 0.67 / 0.33: A's remainder is larger, so A
    // gets the unit although B pays.
    const result = allocate(1n, [part(A, 0, 2n), part(B, 1, 1n)], B)
    expect(asRecord(result)).toEqual({ [A]: 1n, [B]: 0n })
  })

  it('member order beats id', () => {
    // B's id sorts after A's, but B comes first in the group.
    const result = allocate(1n, [part(A, 1), part(B, 0)], null)
    expect(asRecord(result)).toEqual({ [A]: 0n, [B]: 1n })
  })

  it('id breaks equal member order', () => {
    const result = allocate(1n, [part(B, 0), part(A, 0)], null)
    expect(asRecord(result)).toEqual({ [A]: 1n, [B]: 0n })
  })
})

describe('compareLeftoverPriority (the sort comparator)', () => {
  const share = (id: string, order: number, remainder: bigint) => ({
    part: { id, order, weight: 1n },
    remainder,
  })
  const shareArb = fc.record({
    id: fc.uuid(),
    order: fc.nat({ max: 3 }),
    remainder: fc.bigInt({ min: 0n, max: 3n }),
  })
  const payerArb = fc.oneof(fc.uuid(), fc.constant(null))

  it('returns 0 for the same share (reflexive)', () => {
    const x = share(A, 0, 1n)
    expect(compareLeftoverPriority(x, x, null)).toBe(0)
    expect(compareLeftoverPriority(x, x, A)).toBe(0)
  })

  it('is reflexive and antisymmetric (property)', () => {
    fc.assert(
      fc.property(shareArb, shareArb, payerArb, (a, b, payer) => {
        const x = share(a.id, a.order, a.remainder)
        const y = share(b.id, b.order, b.remainder)
        expect(compareLeftoverPriority(x, x, payer)).toBe(0)
        expect(Math.sign(compareLeftoverPriority(x, y, payer))).toBe(
          -Math.sign(compareLeftoverPriority(y, x, payer)),
        )
      }),
    )
  })
})

describe('allocate: FM examples', () => {
  // The leftover unit goes to the payer, then by member order; FM's stated
  // splits happen to follow the same rule, so we assert them exactly.
  const expectFm = (fixture: FmExpenseFixture) => {
    const result = allocate(
      fixture.totalMinor,
      partsOf(fixture),
      fixture.payerId,
    )
    expect(asRecord(result)).toEqual(fixture.fmSplits)
  }

  it('$24.50 split 4 ways', () => expectFm(coffeeRun))
  it('$142.37 split 3 ways', () => expectFm(electricity))
  it('$34.99 split 5 ways', () => expectFm(coolerAndIce))
  it('¥4,850 split 4 ways', () => expectFm(fushimiInari))
  it('$0 share for the driver (exact split)', () => expectFm(gasDriverZero))
  it('shares 2:2:1:1', () => expectFm(izakayaShares))
  it('percentages 30/20/30/20', () => expectFm(sushiPercent))
})

describe('allocate: invalid input is rejected', () => {
  const one = [{ id: A, weight: 1n, order: 0 }]

  it('negative weights', () => {
    expect(
      codeOf(() =>
        allocate(100n, [...one, { id: B, weight: -1n, order: 1 }], null),
      ),
    ).toBe('NEGATIVE_WEIGHT')
  })

  it('zero total weight', () => {
    expect(
      codeOf(() =>
        allocate(
          100n,
          [
            { id: A, weight: 0n, order: 0 },
            { id: B, weight: 0n, order: 1 },
          ],
          null,
        ),
      ),
    ).toBe('ZERO_TOTAL_WEIGHT')
  })

  it('empty parts', () => {
    expect(codeOf(() => allocate(100n, [], null))).toBe('EMPTY_PARTS')
  })

  it('duplicate ids', () => {
    expect(
      codeOf(() =>
        allocate(100n, [...one, { id: A, weight: 2n, order: 1 }], null),
      ),
    ).toBe('DUPLICATE_ID')
  })

  it('negative total', () => {
    expect(codeOf(() => allocate(-1n, one, null))).toBe('NEGATIVE_TOTAL')
  })

  it.each([
    'mem_noah',
    'ABCDEF00-0000-4000-8000-000000000001', // uppercase
    '{00000000-0000-4000-8000-000000000001}',
    '000000000000400080000000000000001', // no dashes
    ' 00000000-0000-4000-8000-000000000001',
    '',
  ])('ids that are not canonical lowercase UUIDs: %j', (id) => {
    expect(
      codeOf(() => allocate(100n, [{ id, weight: 1n, order: 0 }], null)),
    ).toBe('INVALID_ID')
  })

  it.each([NaN, Infinity, -Infinity, 1.5, -1, Number.MAX_SAFE_INTEGER + 1])(
    'order that is NaN, infinite, fractional or negative: %p',
    (order) => {
      expect(
        codeOf(() => allocate(100n, [{ id: A, weight: 1n, order }], null)),
      ).toBe('INVALID_ORDER')
    },
  )
})

describe('split types reduced to weights', () => {
  const members = [
    { id: A, order: 0 },
    { id: B, order: 1 },
  ]

  it('equal: weight 1n per included member', () => {
    expect(equalWeights(members)).toEqual([
      { id: A, order: 0, weight: 1n },
      { id: B, order: 1, weight: 1n },
    ])
  })

  it('shares: whole shares only', () => {
    expect(
      sharesWeights([
        { id: A, order: 0, shares: 2n },
        { id: B, order: 1, shares: 0n },
      ]),
    ).toEqual([
      { id: A, order: 0, weight: 2n },
      { id: B, order: 1, weight: 0n },
    ])
    expect(
      codeOf(() => sharesWeights([{ id: A, order: 0, shares: -1n }])),
    ).toBe('INVALID_SHARES')
    // A runtime number (e.g. 1.5 from JSON) is not a whole bigint share.
    expect(
      codeOf(() =>
        sharesWeights([{ id: A, order: 0, shares: 1.5 as unknown as bigint }]),
      ),
    ).toBe('INVALID_SHARES')
  })

  it('percent: "33.33" parses to 3333n basis points', () => {
    expect(percentToBasisPoints('33.33')).toBe(3333n)
    expect(percentToBasisPoints('30')).toBe(3000n)
    expect(percentToBasisPoints('0.5')).toBe(50n)
    expect(percentToBasisPoints('100.00')).toBe(10000n)
    expect(percentToBasisPoints('0')).toBe(0n)
  })

  it('percent: more than 2 decimals is rejected', () => {
    expect(codeOf(() => percentToBasisPoints('33.333'))).toBe('INVALID_PERCENT')
  })

  it('percent: not totalling 100.00 is rejected', () => {
    expect(
      codeOf(() =>
        percentWeights([
          { id: A, order: 0, percent: '50' },
          { id: B, order: 1, percent: '45' },
        ]),
      ),
    ).toBe('PERCENT_NOT_100')
    expect(
      percentWeights([
        { id: A, order: 0, percent: '33.33' },
        { id: B, order: 1, percent: '66.67' },
      ]),
    ).toEqual([
      { id: A, order: 0, weight: 3333n },
      { id: B, order: 1, weight: 6667n },
    ])
  })

  it.each([
    '.5',
    '5.',
    '005',
    ' 5',
    '5 ',
    '-5',
    '+5',
    '1e2',
    '1,5',
    '1000',
    '',
  ])('percent: the frozen grammar rejects %j', (input) => {
    expect(codeOf(() => percentToBasisPoints(input))).toBe('INVALID_PERCENT')
  })

  it('percent: a non-string is rejected', () => {
    expect(codeOf(() => percentToBasisPoints(30 as unknown as string))).toBe(
      'INVALID_PERCENT',
    )
  })

  it('exact: amounts not summing to the total are rejected', () => {
    expect(
      codeOf(() =>
        exactWeights(1000n, [
          { id: A, order: 0, amountMinor: 600n },
          { id: B, order: 1, amountMinor: 399n },
        ]),
      ),
    ).toBe('EXACT_SUM_MISMATCH')
  })

  it('exact: a negative amount is rejected', () => {
    expect(
      codeOf(() =>
        exactWeights(1000n, [
          { id: A, order: 0, amountMinor: 1100n },
          { id: B, order: 1, amountMinor: -100n },
        ]),
      ),
    ).toBe('NEGATIVE_EXACT_AMOUNT')
  })

  it('exact: a zero original amount is rejected', () => {
    expect(
      codeOf(() =>
        exactWeights(0n, [
          { id: A, order: 0, amountMinor: 0n },
          { id: B, order: 1, amountMinor: 0n },
        ]),
      ),
    ).toBe('NON_POSITIVE_EXPENSE_TOTAL')
  })

  it('exact: allocating the original total returns the amounts unchanged', () => {
    const parts = exactWeights(1000n, [
      { id: A, order: 0, amountMinor: 667n },
      { id: B, order: 1, amountMinor: 333n },
    ])
    expect(asRecord(allocate(1000n, parts, B))).toEqual({
      [A]: 667n,
      [B]: 333n,
    })
  })

  it('exact: a zero converted total allocates 0n to everyone', () => {
    const parts = exactWeights(1000n, [
      { id: A, order: 0, amountMinor: 1000n },
      { id: B, order: 1, amountMinor: 0n },
    ])
    expect(asRecord(allocate(0n, parts, A))).toEqual({ [A]: 0n, [B]: 0n })
  })

  it('exact: a converted total splits in the original proportions', () => {
    // ¥3,000 as 2,000 / 1,000 → converted to $20.01: 13.34 / 6.67.
    const parts = exactWeights(3000n, [
      { id: A, order: 0, amountMinor: 2000n },
      { id: B, order: 1, amountMinor: 1000n },
    ])
    expect(asRecord(allocate(2001n, parts, null))).toEqual({
      [A]: 1334n,
      [B]: 667n,
    })
  })
})

describe('reductions + allocate together (property)', () => {
  it('percent splits always sum to the total and follow the basis points', () => {
    fc.assert(
      fc.property(
        fc
          .array(fc.nat({ max: 10000 }), { minLength: 1, maxLength: 8 })
          .map((cuts) => {
            // Split 10000 bp into pieces that sum exactly to 10000.
            const points = [0, ...cuts.sort((a, b) => a - b), 10000]
            return points.slice(1).map((p, i) => BigInt(p - points[i]))
          }),
        fc.bigInt({ min: 0n, max: 10n ** 12n }),
        (bps, total) => {
          const members = bps.map((bp, i) => ({
            id: uuid(i + 1),
            order: i,
            percent: `${bp / 100n}.${String(bp % 100n).padStart(2, '0')}`,
          }))
          const result = allocate(total, percentWeights(members), null)
          expect(sum(result.values())).toBe(total)
          members.forEach((m, i) => {
            const got = result.get(m.id)!
            const floor = (total * bps[i]) / 10000n
            expect(got === floor || got === floor + 1n).toBe(true)
          })
        },
      ),
    )
  })
})
