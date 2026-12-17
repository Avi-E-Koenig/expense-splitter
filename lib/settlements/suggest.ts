/**
 * Settle-up suggestions (#26): which payments would square the group, how
 * that compares with who owes whom directly, and why each balance is what
 * it is. Pure and read-only: from the snapshot's checked balances and
 * activity, in the group currency's bigint minor units. Nothing here
 * affects the ledger, validation or what may be deleted.
 */
import type { ActivityItem } from '@/lib/dashboard/rows'
import { rateStatus } from '@/lib/fx/policy'
import { storedRate, type FxQuote } from '@/lib/fx/quote'
import { minorUnits, type CurrencyCode } from '@/lib/money/currencies'
import { MAX_ABS_AMOUNT_MINOR } from '@/lib/money/decimal'
import { directDebts, simplify } from '@/lib/money/simplify'
import type { Debt } from '@/lib/money/settle-types'

/** 1 USD in cents: a USD group's threshold needs no rate. */
const USD_SMALL_BALANCE_MINOR = 100n

/**
 * Below this a payment is a "small balance left", not a suggestion, in the
 * group currency's minor units; null shows every balance. Display only.
 *
 * Spec #26: "Balances under the USD-1 equivalent show as 'small balance
 * left' (all shown if no fresh rate), still settleable." docs/fx.md §7
 * (story 110): a FRESH USD pair only.
 *
 * - USD: 100 cents.
 * - Another currency: `usdPair` is fx_pair('USD', currency), "1 USD =
 *   rate currency" (for a USD base that is the stored leg itself, never
 *   rounded). Fresh at `now` (lib/fx/policy.ts): the smallest whole minor
 *   amount that isn't under 1 USD, ceil(rate × 10^minor units). A balance
 *   is small exactly when it is under 1 USD at that rate: for a whole
 *   amount x, x < rate × 10^e ⇔ x < ceil(rate × 10^e). So €0.8543 = $1
 *   gives 86 cents: €0.85 is small, €0.86 isn't.
 * - Stale or missing pair: null.
 */
export function smallBalanceThreshold(
  currency: CurrencyCode,
  usdPair: FxQuote | null,
  now: Date,
): bigint | null {
  if (currency === 'USD') return USD_SMALL_BALANCE_MINOR
  if (usdPair === null || rateStatus(usdPair, now) !== 'fresh') return null
  const { num, den } = storedRate(usdPair.rate)
  const scaled = num * 10n ** BigInt(minorUnits(currency))
  return (scaled + den - 1n) / den
}

export interface PlanMember {
  id: string
  order: number
  net: bigint
}

export interface Suggestion extends Debt {
  /**
   * How many payments it takes: one payment may hold at most
   * MAX_ABS_AMOUNT_MINOR (record_settlement's limit); a balance can be
   * larger. Each is recorded on its own; the plan recomputes after each.
   */
  payments: number
}

export interface SettlePlan {
  /** In the order shown (simplify's step order), at or above the threshold. */
  suggestions: Suggestion[]
  /** Below the threshold: shown as "small balance left", still settleable. */
  small: Suggestion[]
  /** Who owes whom from the ledger itself, after netting and cycles. */
  direct: Debt[]
  /** Every net is 0 (and there is something to have settled). */
  settled: boolean
}

/** How many payments a debt takes (one holds at most a transaction's limit). */
export const paymentsFor = (amount: bigint) =>
  Number((amount + MAX_ABS_AMOUNT_MINOR - 1n) / MAX_ABS_AMOUNT_MINOR)

/** The ledger as debts: a split owes its payer; a payment is owed back. */
export function ledgerEdges(activity: readonly ActivityItem[]): Debt[] {
  const edges: Debt[] = []
  for (const item of activity) {
    if (item.kind === 'expense') {
      for (const s of item.splits) {
        edges.push({ from: s.memberId, to: item.payerId, amount: s.owed })
      }
    } else {
      // A paid B: B now owes A that back.
      edges.push({ from: item.to, to: item.from, amount: item.groupAmount })
    }
  }
  return edges
}

/**
 * The plan for one snapshot, or null if its numbers can't be planned
 * (they don't reconcile: the page shows its ledger problem instead).
 */
export function settlePlan(
  members: readonly PlanMember[],
  activity: readonly ActivityItem[],
  /** smallBalanceThreshold's answer: null shows every balance. */
  threshold: bigint | null,
): SettlePlan | null {
  let steps: Debt[]
  let direct: Debt[]
  try {
    steps = simplify(members)
    direct = directDebts(members, ledgerEdges(activity))
  } catch {
    return null
  }
  const suggestions: Suggestion[] = []
  const small: Suggestion[] = []
  for (const step of steps) {
    const s = { ...step, payments: paymentsFor(step.amount) }
    if (threshold !== null && step.amount < threshold) small.push(s)
    else suggestions.push(s)
  }
  return {
    suggestions,
    small,
    direct,
    settled: activity.length > 0 && members.every((m) => m.net === 0n),
  }
}

/**
 * "Direct debts after netting and cycle cancellation: N payments →
 * complete settlement plan: M payments". Counted in PAYMENTS, not debts:
 * a debt over one transaction's limit takes several either way. The plan
 * includes small balances (they still need paying to square up). A
 * reduction is claimed only when there is one: greedy isn't minimal, and
 * the direct view can need fewer.
 */
export function comparison(plan: SettlePlan): {
  direct: number
  planned: number
  fewer: boolean
} {
  const count = (debts: readonly Debt[]) =>
    debts.reduce((n, d) => n + paymentsFor(d.amount), 0)
  const direct = count(plan.direct)
  const planned = count([...plan.suggestions, ...plan.small])
  return { direct, planned, fewer: planned < direct }
}
