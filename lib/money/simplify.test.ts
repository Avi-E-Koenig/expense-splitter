// simplify + directDebts, specified test-first (issue #13).
// Contract and rules: ./settle-types.ts.
import fc from 'fast-check'
import { MAX_ABS_AGGREGATE_MINOR } from './decimal'
import { MoneyInputError } from './errors'
import {
  SimplifyError,
  type Debt,
  type NetBalance,
  type SettleMember,
  type SimplifyErrorCode,
} from './settle-types'
import { allocate } from './allocate'
import { directDebts, simplify } from './simplify'
import { equalWeights } from './weights'

// ---------------------------------------------------------------- helpers

function codeOf(fn: () => unknown): SimplifyErrorCode | undefined {
  try {
    fn()
  } catch (error) {
    if (error instanceof SimplifyError) return error.code
    throw error
  }
  return undefined
}

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const A = uuid(1)
const B = uuid(2)
const C = uuid(3)
const D = uuid(4)
const E = uuid(5)
const X = uuid(6)

const net = (id: string, value: bigint, order = 0): NetBalance => ({
  id,
  order,
  net: value,
})
const member = (id: string, order = 0): SettleMember => ({ id, order })
const debt = (from: string, to: string, amount: bigint): Debt => ({
  from,
  to,
  amount,
})

/** Each member's net from a list of "from owes to" edges (> 0n: is owed). */
function netsOf(edges: readonly Debt[]): Map<string, bigint> {
  const result = new Map<string, bigint>()
  const add = (id: string, delta: bigint) =>
    result.set(id, (result.get(id) ?? 0n) + delta)
  for (const { from, to, amount } of edges) {
    add(from, -amount)
    add(to, amount)
  }
  return result
}

/** A net map without its zero entries, for comparisons. */
const nonZero = (nets: Map<string, bigint>) =>
  Object.fromEntries([...nets].filter(([, v]) => v !== 0n))

/** The payments' effect on each member, as a net map. */
const netsOfNetBalances = (nets: readonly NetBalance[]) =>
  new Map(nets.map((n) => [n.id, n.net]))

/** Pairwise netting, the reference: "a|b" (a < b) → amount a owes b. */
function pairNets(edges: readonly Debt[]): Map<string, bigint> {
  const result = new Map<string, bigint>()
  for (const { from, to, amount } of edges) {
    if (from === to) continue
    const [key, sign] =
      from < to ? [`${from}|${to}`, 1n] : [`${to}|${from}`, -1n]
    result.set(key, (result.get(key) ?? 0n) + sign * amount)
  }
  return result
}

/** True if the "from → to" graph has a directed cycle (Kahn's algorithm). */
function hasCycle(edges: readonly Debt[]): boolean {
  const indegree = new Map<string, number>()
  const out = new Map<string, string[]>()
  for (const { from, to } of edges) {
    indegree.set(from, indegree.get(from) ?? 0)
    indegree.set(to, (indegree.get(to) ?? 0) + 1)
    out.set(from, [...(out.get(from) ?? []), to])
  }
  const ready = [...indegree].filter(([, d]) => d === 0).map(([id]) => id)
  let seen = 0
  while (ready.length > 0) {
    const id = ready.pop()!
    seen++
    for (const next of out.get(id) ?? []) {
      const d = indegree.get(next)! - 1
      indegree.set(next, d)
      if (d === 0) ready.push(next)
    }
  }
  return seen < indegree.size
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

// ------------------------------------------------------------ arbitraries

/** Amounts: small (many ties), everyday, and past 2^53. */
const amountArb = fc.oneof(
  fc.bigInt({ min: 0n, max: 5n }),
  fc.bigInt({ min: 0n, max: 100_000n }),
  fc.bigInt({ min: MAX_SAFE, max: 10n ** 17n }),
)

/** Zero-sum nets: the last member takes minus the sum of the others. */
const netsArb = fc
  .uniqueArray(fc.uuid(), { minLength: 0, maxLength: 12 })
  .chain((ids) =>
    fc.tuple(
      fc.constant(ids),
      fc.array(fc.tuple(amountArb, fc.boolean()), {
        minLength: ids.length,
        maxLength: ids.length,
      }),
      fc.array(fc.nat({ max: 3 }), {
        minLength: ids.length,
        maxLength: ids.length,
      }),
    ),
  )
  .map(([ids, values, orders]) => {
    const nets = ids.map((id, i) => {
      const [amount, negative] = values[i]
      return net(id, negative ? -amount : amount, orders[i])
    })
    if (nets.length === 0) return nets
    let rest = 0n
    for (const n of nets.slice(0, -1)) rest += n.net
    const last = nets[nets.length - 1]
    nets[nets.length - 1] = { ...last, net: -rest }
    return nets
  })

/** Members plus ledger edges among them (self- and 0n edges included). */
const ledgerArb = fc
  .uniqueArray(fc.uuid(), { minLength: 1, maxLength: 10 })
  .chain((ids) =>
    fc.tuple(
      fc.constant(ids.map((id, i) => member(id, i % 3))),
      fc.array(
        fc.record({
          from: fc.constantFrom(...ids),
          to: fc.constantFrom(...ids),
          amount: amountArb,
        }),
        { maxLength: 40 },
      ),
    ),
  )

// ------------------------------------------------------------ simplify

describe('simplify: properties (fast-check)', () => {
  it('preserves every member’s net: the payments settle everyone', () => {
    fc.assert(
      fc.property(netsArb, (nets) => {
        const payments = simplify(nets)
        expect(nonZero(netsOf(payments))).toEqual(
          nonZero(netsOfNetBalances(nets)),
        )
      }),
    )
  })

  it('every payment is from a debtor to a creditor, > 0n, never to self', () => {
    fc.assert(
      fc.property(netsArb, (nets) => {
        const byId = netsOfNetBalances(nets)
        for (const p of simplify(nets)) {
          expect(p.from).not.toBe(p.to)
          expect(p.amount > 0n).toBe(true)
          expect(byId.get(p.from)! < 0n).toBe(true)
          expect(byId.get(p.to)! > 0n).toBe(true)
        }
      }),
    )
  })

  it('makes at most (non-zero members − 1) payments, so at most n − 1', () => {
    fc.assert(
      fc.property(netsArb, (nets) => {
        const nonZeroCount = nets.filter((n) => n.net !== 0n).length
        const count = simplify(nets).length
        expect(count).toBeLessThanOrEqual(Math.max(nonZeroCount - 1, 0))
        expect(count).toBeLessThanOrEqual(Math.max(nets.length - 1, 0))
      }),
    )
  })

  it('all-zero nets give no payments', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.uuid(), { maxLength: 12 }), (ids) => {
        expect(simplify(ids.map((id) => net(id, 0n)))).toEqual([])
      }),
    )
  })

  it('is deterministic, whatever the order of the input', () => {
    fc.assert(
      fc.property(
        netsArb.chain((nets) =>
          fc.tuple(
            fc.constant(nets),
            fc.shuffledSubarray(nets, {
              minLength: nets.length,
              maxLength: nets.length,
            }),
          ),
        ),
        ([nets, shuffled]) => {
          expect(simplify(shuffled)).toEqual(simplify(nets))
        },
      ),
    )
  })

  it('does not mutate its input', () => {
    fc.assert(
      fc.property(netsArb, (nets) => {
        const copy = nets.map((n) => ({ ...n }))
        simplify(nets)
        expect(nets).toEqual(copy)
      }),
    )
  })

  it('each step pays the largest creditor from the largest debtor', () => {
    // Replays the steps: before each payment, its `to` must rank first
    // among creditors and its `from` first among debtors, by |net| desc,
    // then order, then id.
    fc.assert(
      fc.property(netsArb, (nets) => {
        const live = new Map(nets.map((n) => [n.id, { ...n }]))
        const rank = (x: NetBalance, y: NetBalance) => {
          const ax = x.net < 0n ? -x.net : x.net
          const ay = y.net < 0n ? -y.net : y.net
          if (ax !== ay) return ax > ay ? -1 : 1
          if (x.order !== y.order) return x.order - y.order
          return x.id < y.id ? -1 : x.id > y.id ? 1 : 0
        }
        for (const p of simplify(nets)) {
          const all = [...live.values()]
          const creditor = all.filter((n) => n.net > 0n).sort(rank)[0]
          const debtor = all.filter((n) => n.net < 0n).sort(rank)[0]
          expect(p.to).toBe(creditor.id)
          expect(p.from).toBe(debtor.id)
          const amount = creditor.net < -debtor.net ? creditor.net : -debtor.net
          expect(p.amount).toBe(amount)
          creditor.net -= amount
          debtor.net += amount
        }
        for (const n of live.values()) expect(n.net).toBe(0n)
      }),
    )
  })

  it('amounts above Number.MAX_SAFE_INTEGER stay exact', () => {
    const big = MAX_SAFE + 2n // 9007199254740993, not a double
    expect(simplify([net(A, big), net(B, -big)])).toEqual([debt(B, A, big)])
  })
})

describe('simplify: regressions (deterministic)', () => {
  it('an empty group has no payments', () => {
    expect(simplify([])).toEqual([])
  })

  it('largest debtor pays the largest creditor first', () => {
    const nets = [net(A, 30n), net(B, -10n), net(C, -20n)]
    expect(simplify(nets)).toEqual([debt(C, A, 20n), debt(B, A, 10n)])
  })

  it('pays the smaller of the two |nets| and carries the rest', () => {
    // A is owed 50; C owes 40 and is paid down in full, B covers the rest.
    const nets = [net(A, 50n), net(B, -10n), net(C, -40n)]
    expect(simplify(nets)).toEqual([debt(C, A, 40n), debt(B, A, 10n)])
  })

  it('creditor tie: member order beats id', () => {
    // A and B are both owed 10; B's id sorts later but B is first in order.
    const nets = [net(A, 10n, 1), net(B, 10n, 0), net(C, -20n, 2)]
    expect(simplify(nets)).toEqual([debt(C, B, 10n), debt(C, A, 10n)])
  })

  it('creditor tie: id breaks equal order', () => {
    const nets = [net(B, 10n), net(A, 10n), net(C, -20n)]
    expect(simplify(nets)).toEqual([debt(C, A, 10n), debt(C, B, 10n)])
  })

  it('debtor tie: member order beats id', () => {
    const nets = [net(A, -10n, 1), net(B, -10n, 0), net(C, 20n, 2)]
    expect(simplify(nets)).toEqual([debt(B, C, 10n), debt(A, C, 10n)])
  })

  it('debtor tie: id breaks equal order', () => {
    const nets = [net(B, -10n), net(A, -10n), net(C, 20n)]
    expect(simplify(nets)).toEqual([debt(A, C, 10n), debt(B, C, 10n)])
  })

  it('a larger |net| beats a lower order', () => {
    const nets = [net(A, 5n, 0), net(B, 15n, 9), net(C, -20n, 1)]
    expect(simplify(nets)).toEqual([debt(C, B, 15n), debt(C, A, 5n)])
  })

  it('is not guaranteed minimal: here greedy makes 4 payments, 3 suffice', () => {
    // Optimal: {D +3, C −3} and {A +4, B −2, E −2} are separate zero-sum
    // groups, so 1 + 2 = 3 payments. Greedy pairs the largest creditor A
    // (+4) with the largest debtor C (−3), which mixes the two groups and
    // costs a fourth payment.
    const nets = [
      net(A, 4n, 0),
      net(B, -2n, 1),
      net(C, -3n, 2),
      net(D, 3n, 3),
      net(E, -2n, 4),
    ]
    expect(simplify(nets)).toEqual([
      debt(C, A, 3n),
      debt(B, D, 2n),
      debt(E, A, 1n),
      debt(E, D, 1n),
    ])
  })
})

describe('simplify: rejections', () => {
  it.each([
    ['a number', 1],
    ['an object that stringifies to a UUID', { toString: () => A }],
  ])('rejects an id that is %s (INVALID_ID)', (_, id) => {
    expect(codeOf(() => simplify([net(id as unknown as string, 0n)]))).toBe(
      'INVALID_ID',
    )
  })

  it.each([
    ['a number', 5],
    ['a string', '5'],
  ])('rejects a net that is %s (INVALID_AMOUNT)', (_, value) => {
    const nets = [net(A, value as unknown as bigint), net(B, -5n)]
    expect(codeOf(() => simplify(nets))).toBe('INVALID_AMOUNT')
  })

  it('rejects a non-zero sum', () => {
    expect(codeOf(() => simplify([net(A, 10n), net(B, -9n)]))).toBe(
      'NETS_NOT_ZERO_SUM',
    )
  })

  it('rejects a single non-zero member (a sum that is not 0n)', () => {
    expect(codeOf(() => simplify([net(A, 1n)]))).toBe('NETS_NOT_ZERO_SUM')
  })

  it('rejects a non-canonical id', () => {
    expect(codeOf(() => simplify([net(uuid(0xabc).toUpperCase(), 0n)]))).toBe(
      'INVALID_ID',
    )
  })

  it('rejects a duplicate id', () => {
    expect(codeOf(() => simplify([net(A, 1n), net(A, -1n)]))).toBe(
      'DUPLICATE_ID',
    )
  })

  it.each([NaN, Infinity, -Infinity, 1.5, -1, Number.MAX_SAFE_INTEGER + 1])(
    'rejects order %s',
    (order) => {
      expect(codeOf(() => simplify([net(A, 0n, order)]))).toBe('INVALID_ORDER')
    },
  )

  it('rejects a net outside the aggregate range (MoneyInputError)', () => {
    const tooBig = MAX_ABS_AGGREGATE_MINOR + 1n
    const call = () => simplify([net(A, tooBig), net(B, -tooBig)])
    expect(call).toThrow(MoneyInputError)
    expect(call).toThrow('AMOUNT_OUT_OF_RANGE')
  })

  it('accepts nets at the aggregate limit', () => {
    const max = MAX_ABS_AGGREGATE_MINOR
    expect(simplify([net(A, max), net(B, -max)])).toEqual([debt(B, A, max)])
  })
})

// --------------------------------------------------------- directDebts

describe('directDebts: properties (fast-check)', () => {
  it('preserves every member’s net', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        expect(nonZero(netsOf(directDebts(members, edges)))).toEqual(
          nonZero(netsOf(edges)),
        )
      }),
    )
  })

  it('direct and simplified graphs preserve the same nets', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        const ledgerNets = netsOf(edges)
        const nets = members.map((m) => ({
          ...m,
          net: ledgerNets.get(m.id) ?? 0n,
        }))
        const direct = nonZero(netsOf(directDebts(members, edges)))
        const simplified = nonZero(netsOf(simplify(nets)))
        expect(direct).toEqual(nonZero(ledgerNets))
        expect(simplified).toEqual(direct)
      }),
    )
  })

  it('leaves no directed cycle', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        expect(hasCycle(directDebts(members, edges))).toBe(false)
      }),
    )
  })

  it('only keeps netted pairs, in their direction, never above their amount', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        const pairs = pairNets(edges)
        for (const { from, to, amount } of directDebts(members, edges)) {
          const netted =
            from < to
              ? pairs.get(`${from}|${to}`)
              : -(pairs.get(`${to}|${from}`) ?? 0n)
          expect(netted).toBeDefined()
          expect(amount <= netted!).toBe(true)
        }
      }),
    )
  })

  it('has at most one edge per pair, > 0n, never to self', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        const seen = new Set<string>()
        for (const { from, to, amount } of directDebts(members, edges)) {
          expect(from).not.toBe(to)
          expect(amount > 0n).toBe(true)
          const key = from < to ? `${from}|${to}` : `${to}|${from}`
          expect(seen.has(key)).toBe(false)
          seen.add(key)
        }
      }),
    )
  })

  it('is sorted by (from order, from id, to order, to id)', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        const order = new Map(members.map((m) => [m.id, m.order]))
        const key = (d: Debt) =>
          [order.get(d.from)!, d.from, order.get(d.to)!, d.to] as const
        const result = directDebts(members, edges)
        for (let i = 1; i < result.length; i++) {
          const [a, b] = [key(result[i - 1]), key(result[i])]
          const cmp =
            a[0] - b[0] ||
            (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) ||
            a[2] - b[2] ||
            (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0)
          expect(cmp).toBeLessThan(0)
        }
      }),
    )
  })

  it('is deterministic, whatever the order of members and edges', () => {
    fc.assert(
      fc.property(
        ledgerArb.chain(([members, edges]) =>
          fc.tuple(
            fc.constant(members),
            fc.constant(edges),
            fc.shuffledSubarray(members, {
              minLength: members.length,
              maxLength: members.length,
            }),
            fc.shuffledSubarray(edges, {
              minLength: edges.length,
              maxLength: edges.length,
            }),
          ),
        ),
        ([members, edges, members2, edges2]) => {
          expect(directDebts(members2, edges2)).toEqual(
            directDebts(members, edges),
          )
        },
      ),
    )
  })

  it('does not mutate its inputs', () => {
    fc.assert(
      fc.property(ledgerArb, ([members, edges]) => {
        const membersCopy = members.map((m) => ({ ...m }))
        const edgesCopy = edges.map((e) => ({ ...e }))
        directDebts(members, edges)
        expect(members).toEqual(membersCopy)
        expect(edges).toEqual(edgesCopy)
      }),
    )
  })

  it('a settled ledger (all nets zero, e.g. pure cycles) has no direct debts', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 8 }),
        amountArb,
        (ids, amount) => {
          // A ring: ids[0] → ids[1] → … → ids[0], all the same amount.
          const edges = ids.map((id, i) =>
            debt(id, ids[(i + 1) % ids.length], amount),
          )
          expect(
            directDebts(
              ids.map((id) => member(id)),
              edges,
            ),
          ).toEqual([])
        },
      ),
    )
  })
})

describe('directDebts: regressions (deterministic)', () => {
  const members = [member(A, 0), member(B, 1), member(C, 2), member(D, 3)]

  it('no edges, no debts', () => {
    expect(directDebts(members, [])).toEqual([])
  })

  it('nets one pair: A owes B 10, B owes A 4 → A owes B 6', () => {
    expect(directDebts(members, [debt(A, B, 10n), debt(B, A, 4n)])).toEqual([
      debt(A, B, 6n),
    ])
  })

  it('sums repeated edges in one direction', () => {
    expect(directDebts(members, [debt(A, B, 10n), debt(A, B, 5n)])).toEqual([
      debt(A, B, 15n),
    ])
  })

  it('a pair that nets to zero disappears', () => {
    expect(directDebts(members, [debt(A, B, 7n), debt(B, A, 7n)])).toEqual([])
  })

  it('ignores self-edges and 0n edges', () => {
    expect(
      directDebts(members, [debt(A, A, 50n), debt(B, C, 0n), debt(C, D, 3n)]),
    ).toEqual([debt(C, D, 3n)])
  })

  it('cancels a full 3-cycle', () => {
    const edges = [debt(A, B, 10n), debt(B, C, 10n), debt(C, A, 10n)]
    expect(directDebts(members, edges)).toEqual([])
  })

  it('cancels a partial 3-cycle down to its smallest edge', () => {
    // A→B 10, B→C 5, C→A 5: the cycle's minimum is 5, leaving A→B 5.
    const edges = [debt(A, B, 10n), debt(B, C, 5n), debt(C, A, 5n)]
    expect(directDebts(members, edges)).toEqual([debt(A, B, 5n)])
  })

  it('cancels two cycles that share an edge', () => {
    // A→B 10 is on both A→B→C→A (C→A 3) and A→B→D→A (D→A 4).
    const edges = [
      debt(A, B, 10n),
      debt(B, C, 3n),
      debt(C, A, 3n),
      debt(B, D, 4n),
      debt(D, A, 4n),
    ]
    expect(directDebts(members, edges)).toEqual([debt(A, B, 3n)])
  })

  it('keeps a chain (no cycle): A→B 5, B→C 5 stays two edges', () => {
    // Simplified would be one payment (A→C 5); the direct view keeps who
    // actually owes whom. This is the "direct vs simplified" comparison.
    const edges = [debt(A, B, 5n), debt(B, C, 5n)]
    expect(directDebts(members, edges)).toEqual(edges)
    expect(
      simplify([net(A, -5n, 0), net(B, 0n, 1), net(C, 5n, 2), net(D, 0n, 3)]),
    ).toEqual([debt(A, C, 5n)])
  })

  it('settlement edges reduce the debt (B paid A 4 → edge A owes B 4)', () => {
    // Expense: B owes A 10. Settlement: B paid A 4, mapped to A → B 4.
    expect(directDebts(members, [debt(B, A, 10n), debt(A, B, 4n)])).toEqual([
      debt(B, A, 6n),
    ])
  })

  it('picks the first cycle by DFS in (order, id) order', () => {
    // A→B 5 lies on two cycles: A→B→C→A and A→B→D→A. DFS from A reaches
    // B, then tries B's neighbours in order: C (order 2) before D (order 3).
    // Cancelling the C cycle uses up A→B, so the D path survives.
    const edges = [
      debt(A, B, 5n),
      debt(B, C, 5n),
      debt(C, A, 5n),
      debt(B, D, 5n),
      debt(D, A, 5n),
    ]
    expect(directDebts(members, edges)).toEqual([
      debt(B, D, 5n),
      debt(D, A, 5n),
    ])
    // Swap C's and D's order and the other cycle goes first.
    const swapped = [member(A, 0), member(B, 1), member(C, 3), member(D, 2)]
    expect(directDebts(swapped, edges)).toEqual([
      debt(B, C, 5n),
      debt(C, A, 5n),
    ])
  })

  it('DFS tie on equal order: id decides which cycle goes first', () => {
    // As above, all at order 0. B's neighbours by id: D (…4) before
    // X (…6), so the D cycle is cancelled and the X path survives.
    const flat = [member(A), member(B), member(D), member(X)]
    const edges = [
      debt(A, B, 5n),
      debt(B, X, 5n),
      debt(X, A, 5n),
      debt(B, D, 5n),
      debt(D, A, 5n),
    ]
    expect(directDebts(flat, edges)).toEqual([debt(B, X, 5n), debt(X, A, 5n)])
  })

  it('direct can need fewer payments than greedy: 3 vs 4', () => {
    // The same nets as simplify's not-minimal case (A +4, B −2, C −3,
    // D +3, E −2), from a ledger that is already acyclic.
    const five = [
      member(A, 0),
      member(B, 1),
      member(C, 2),
      member(D, 3),
      member(E, 4),
    ]
    const edges = [debt(C, D, 3n), debt(B, A, 2n), debt(E, A, 2n)]
    const direct = directDebts(five, edges)
    expect(direct).toEqual([debt(B, A, 2n), debt(C, D, 3n), debt(E, A, 2n)])
    const ledgerNets = netsOf(edges)
    const nets = five.map((m) => ({ ...m, net: ledgerNets.get(m.id) ?? 0n }))
    expect(simplify(nets)).toHaveLength(4)
  })

  it('a netted edge may exceed the aggregate bound (exact, unbounded)', () => {
    const max = MAX_ABS_AGGREGATE_MINOR
    expect(
      directDebts([member(A), member(B)], [debt(A, B, max), debt(A, B, max)]),
    ).toEqual([debt(A, B, 2n * max)])
  })

  it('large opposing edges cancel exactly', () => {
    const max = MAX_ABS_AGGREGATE_MINOR
    const two = [member(A), member(B)]
    expect(directDebts(two, [debt(A, B, max), debt(B, A, max)])).toEqual([])
    expect(directDebts(two, [debt(A, B, max), debt(B, A, max - 1n)])).toEqual([
      debt(A, B, 1n),
    ])
  })

  it('a realistic ledger: 20 members, 1,000 equal-split expenses', () => {
    // Deterministic pseudo-random ledger through the real allocate path:
    // each expense has a payer and a subset of members, so pairs repeat
    // many times in both directions.
    const group = Array.from({ length: 20 }, (_, i) => member(uuid(i + 1), i))
    let seed = 42
    const next = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % n
    }
    const edges: Debt[] = []
    for (let e = 0; e < 1_000; e++) {
      const payer = group[next(20)]
      const split = group.filter(() => next(3) > 0)
      if (split.length === 0) continue
      const total = BigInt(next(50_000) + 1)
      const shares = allocate(total, equalWeights(split), payer.id)
      for (const [id, owed] of shares) edges.push(debt(id, payer.id, owed))
    }
    const direct = directDebts(group, edges)
    const ledgerNets = netsOf(edges)
    expect(nonZero(netsOf(direct))).toEqual(nonZero(ledgerNets))
    expect(hasCycle(direct)).toBe(false)
    const nets = group.map((m) => ({ ...m, net: ledgerNets.get(m.id) ?? 0n }))
    const payments = simplify(nets)
    expect(payments.length).toBeLessThanOrEqual(19)
    expect(nonZero(netsOf(payments))).toEqual(nonZero(ledgerNets))
  })
})

describe('directDebts: rejections', () => {
  it('rejects a member id that is not a string (INVALID_ID)', () => {
    const members = [member({ toString: () => A } as unknown as string)]
    expect(codeOf(() => directDebts(members, []))).toBe('INVALID_ID')
  })

  it('rejects an edge end that is not a member id string (UNKNOWN_MEMBER)', () => {
    const edge = debt({ toString: () => A } as unknown as string, B, 1n)
    expect(codeOf(() => directDebts([member(A), member(B)], [edge]))).toBe(
      'UNKNOWN_MEMBER',
    )
  })

  it.each([
    ['a number', 3],
    ['a string', '3'],
  ])('rejects an edge amount that is %s (INVALID_AMOUNT)', (_, value) => {
    const edge = debt(A, B, value as unknown as bigint)
    expect(codeOf(() => directDebts([member(A), member(B)], [edge]))).toBe(
      'INVALID_AMOUNT',
    )
  })

  it('rejects an edge naming an unknown member', () => {
    expect(codeOf(() => directDebts([member(A)], [debt(A, B, 1n)]))).toBe(
      'UNKNOWN_MEMBER',
    )
  })

  it('rejects a negative amount', () => {
    expect(
      codeOf(() => directDebts([member(A), member(B)], [debt(A, B, -1n)])),
    ).toBe('NEGATIVE_AMOUNT')
  })

  it('rejects a non-canonical id', () => {
    expect(codeOf(() => directDebts([member('not-a-uuid')], []))).toBe(
      'INVALID_ID',
    )
  })

  it('rejects a duplicate id', () => {
    expect(codeOf(() => directDebts([member(A), member(A)], []))).toBe(
      'DUPLICATE_ID',
    )
  })

  it('rejects an invalid order', () => {
    expect(codeOf(() => directDebts([member(A, -1)], []))).toBe('INVALID_ORDER')
  })

  it('rejects an edge outside the aggregate range (MoneyInputError)', () => {
    const call = () =>
      directDebts(
        [member(A), member(B)],
        [debt(A, B, MAX_ABS_AGGREGATE_MINOR + 1n)],
      )
    expect(call).toThrow(MoneyInputError)
    expect(call).toThrow('AMOUNT_OUT_OF_RANGE')
  })
})

// Timing only, with a loose bound so CI noise can't flake it; correctness
// at this size is covered by the realistic-ledger case above.
describe('performance: 20 members (loose bound)', () => {
  const LOOSE_MS = 250

  it('simplify', () => {
    const nets = Array.from({ length: 20 }, (_, i) =>
      net(uuid(i + 1), BigInt((i * 7919) % 10_007) - 5_000n, i),
    )
    let rest = 0n
    for (const n of nets.slice(0, -1)) rest += n.net
    nets[19] = { ...nets[19], net: -rest }
    const start = performance.now()
    simplify(nets)
    expect(performance.now() - start).toBeLessThan(LOOSE_MS)
  })

  it('directDebts on a dense ledger (every ordered pair)', () => {
    const many = Array.from({ length: 20 }, (_, i) => member(uuid(i + 1), i))
    const edges: Debt[] = []
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        if (i !== j) {
          const amount = BigInt(((i * 31 + j * 17) % 97) + 1)
          edges.push(debt(many[i].id, many[j].id, amount))
        }
      }
    }
    const start = performance.now()
    directDebts(many, edges)
    expect(performance.now() - start).toBeLessThan(LOOSE_MS)
  })
})
