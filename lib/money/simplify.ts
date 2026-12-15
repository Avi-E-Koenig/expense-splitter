import type { DirectDebts, Simplify } from './settle-types'

/** Greedy settle-up suggestions. Contract: settle-types.ts. */
export const simplify: Simplify = () => {
  throw new Error('simplify: not implemented')
}

/** Direct debts after pairwise netting and cycle cancellation. */
export const directDebts: DirectDebts = () => {
  throw new Error('directDebts: not implemented')
}
