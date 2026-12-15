import { checkRange } from './decimal'
import {
  SimplifyError,
  type Debt,
  type DirectDebts,
  type SettleMember,
  type Simplify,
} from './settle-types'

/** Canonical lowercase UUID, as Postgres prints a `uuid` (see types.ts). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The member checks both functions share, in input order so the same bad
 * input always reports the same code (as in allocate).
 */
function validateMembers(members: readonly SettleMember[]) {
  const seen = new Set<string>()
  for (const { id, order } of members) {
    // typeof first: RegExp.test would stringify a non-string id.
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw new SimplifyError('INVALID_ID', String(id))
    }
    if (seen.has(id)) throw new SimplifyError('DUPLICATE_ID', id)
    seen.add(id)
    // isSafeInteger rejects NaN, ±Infinity, fractions and > 2^53 − 1.
    if (!Number.isSafeInteger(order) || order < 0) {
      throw new SimplifyError('INVALID_ORDER', `${id}: ${order}`)
    }
  }
}

/**
 * Member tie-break (negative = `a` first): lower order, then id by code
 * units. Ids are unique within a call, so this is a total order.
 */
function compareMembers(a: SettleMember, b: SettleMember): number {
  if (a.order !== b.order) return a.order - b.order
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

const abs = (x: bigint) => (x < 0n ? -x : x)

/**
 * A broken internal invariant: a bug, never bad input (bad input is a
 * SimplifyError). Turns would-be hangs or wrong answers into a loud error.
 */
function invariant(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`settle-up invariant: ${message}`)
}

/** Reject a non-bigint amount before any bigint arithmetic touches it. */
function checkAmountType(amount: unknown) {
  if (typeof amount !== 'bigint') {
    throw new SimplifyError('INVALID_AMOUNT', String(amount))
  }
}

/**
 * Greedy settle-up. Contract and tie-break rules: settle-types.ts.
 *
 * Each step: the largest creditor gets min(credit, debt) from the largest
 * debtor. That amount zeroes at least one of the two, so every step takes
 * a member out for good, and the last two settle together: at most
 * (non-zero members − 1) steps. With 20 members a linear scan per step is
 * cheaper than keeping a heap.
 */
export const simplify: Simplify = (nets) => {
  validateMembers(nets)
  let sum = 0n
  for (const { net } of nets) {
    checkAmountType(net)
    checkRange(net, 'aggregate')
    sum += net
  }
  if (sum !== 0n) throw new SimplifyError('NETS_NOT_ZERO_SUM', `${sum}`)

  // Working copies: the input is never mutated.
  const live = nets.map(({ id, order, net }) => ({ id, order, net }))
  type Live = (typeof live)[number]
  // Larger |net| first, then the member tie-break.
  const ranksFirst = (a: Live, b: Live) =>
    abs(a.net) !== abs(b.net)
      ? abs(a.net) > abs(b.net)
      : compareMembers(a, b) < 0

  // Each step zeroes at least one member, so the loop is bounded by
  // (non-zero members − 1); balances left after that would be a bug.
  let nonZero = 0
  for (const m of live) if (m.net !== 0n) nonZero++
  const payments: Debt[] = []
  for (let step = 0; step < nonZero - 1; step++) {
    let creditor: Live | undefined
    let debtor: Live | undefined
    for (const m of live) {
      if (m.net > 0n && (!creditor || ranksFirst(m, creditor))) creditor = m
      if (m.net < 0n && (!debtor || ranksFirst(m, debtor))) debtor = m
    }
    // The nets sum to 0n, so a creditor exists exactly when a debtor does.
    if (!creditor || !debtor) break

    const amount = creditor.net < -debtor.net ? creditor.net : -debtor.net
    payments.push({ from: debtor.id, to: creditor.id, amount })
    creditor.net -= amount
    debtor.net += amount
  }
  invariant(
    live.every((m) => m.net === 0n),
    'simplify: balances remain after n − 1 payments',
  )
  return payments
}

/**
 * Direct debts after pairwise netting and cycle cancellation. Contract:
 * settle-types.ts.
 */
export const directDebts: DirectDebts = (members, edges) => {
  validateMembers(members)
  const byId = new Map(members.map((m) => [m.id, m]))

  // 1. Pairwise netting. Key "lo|hi" (lo < hi by id); a positive value
  //    means lo owes hi, a negative one hi owes lo.
  const pairs = new Map<string, bigint>()
  for (const { from, to, amount } of edges) {
    if (!byId.has(from)) throw new SimplifyError('UNKNOWN_MEMBER', from)
    if (!byId.has(to)) throw new SimplifyError('UNKNOWN_MEMBER', to)
    checkAmountType(amount)
    if (amount < 0n) throw new SimplifyError('NEGATIVE_AMOUNT', `${amount}`)
    checkRange(amount, 'aggregate')
    if (from === to || amount === 0n) continue // changes nobody's net
    const [key, signed] =
      from < to ? [`${from}|${to}`, amount] : [`${to}|${from}`, -amount]
    pairs.set(key, (pairs.get(key) ?? 0n) + signed)
  }

  // The netted graph: debtor → (creditor → amount), every amount > 0n.
  const graph = new Map<string, Map<string, bigint>>()
  for (const [key, value] of pairs) {
    if (value === 0n) continue
    const [lo, hi] = key.split('|')
    const [from, to, amount] = value > 0n ? [lo, hi, value] : [hi, lo, -value]
    if (!graph.has(from)) graph.set(from, new Map())
    graph.get(from)!.set(to, amount)
  }

  // 2. Cycle cancellation: each pass removes at least one edge, so there
  //    are at most as many passes as edges. Three guards turn a broken
  //    invariant (e.g. a 0n edge left in the graph, which would close a
  //    min-0 cycle forever) into an immediate error, not a hang: the pass
  //    budget, min > 0n, and "this pass removed an edge".
  const sorted = [...members].sort(compareMembers)
  let budget = 0
  for (const out of graph.values()) budget += out.size
  for (
    let cycle = findCycle(sorted, graph);
    cycle;
    cycle = findCycle(sorted, graph)
  ) {
    invariant(budget-- > 0, 'directDebts: more passes than edges')
    let min = graph.get(cycle[0])!.get(cycle[1])!
    for (let i = 1; i < cycle.length; i++) {
      const amount = graph.get(cycle[i])!.get(cycle[(i + 1) % cycle.length])!
      if (amount < min) min = amount
    }
    invariant(min > 0n, 'directDebts: a cycle edge is not > 0n')
    let removed = 0
    for (let i = 0; i < cycle.length; i++) {
      const out = graph.get(cycle[i])!
      const to = cycle[(i + 1) % cycle.length]
      const left = out.get(to)! - min
      if (left === 0n) {
        out.delete(to)
        removed++
      } else out.set(to, left)
    }
    invariant(removed > 0, 'directDebts: a pass removed no edge')
  }

  // 3. Output in (from, to) member order.
  const result: Debt[] = []
  for (const from of sorted) {
    const out = graph.get(from.id)
    if (!out) continue
    for (const to of sorted) {
      const amount = out.get(to.id)
      if (amount !== undefined)
        result.push({ from: from.id, to: to.id, amount })
    }
  }
  return result
}

/**
 * The first directed cycle a depth-first search finds, visiting members
 * and their creditors in (order, id) order, as the list of ids along it
 * (the edge from the last back to the first closes it); undefined if the
 * graph is acyclic. Classic three colours: on the current path = grey; a
 * grey neighbour closes a cycle.
 */
function findCycle(
  sorted: readonly SettleMember[],
  graph: ReadonlyMap<string, ReadonlyMap<string, bigint>>,
): string[] | undefined {
  const done = new Set<string>()
  const path: string[] = []
  const onPath = new Set<string>()

  const visit = (id: string): string[] | undefined => {
    path.push(id)
    onPath.add(id)
    const out = graph.get(id)
    if (out) {
      for (const next of sorted) {
        if (!out.has(next.id) || done.has(next.id)) continue
        if (onPath.has(next.id)) return path.slice(path.indexOf(next.id))
        const cycle = visit(next.id)
        if (cycle) return cycle
      }
    }
    path.pop()
    onPath.delete(id)
    done.add(id)
    return undefined
  }

  for (const start of sorted) {
    if (done.has(start.id)) continue
    const cycle = visit(start.id)
    if (cycle) return cycle
  }
  return undefined
}
