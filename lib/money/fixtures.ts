/**
 * The FM edge-case expenses from data/sample-groups.json, in minor units.
 *
 * `members` lists everyone in the split, with `order` = the member's index
 * in the group's `members` array. `fmSplits` is what the FM data states for
 * each member. The spec says the seed data "doesn't guarantee one fixed rule"
 * for the leftover unit, so `fmSplits` is FM's answer, not automatically
 * ours: Avi decides which ones to assert against.
 *
 * Amounts were converted by hand from the JSON's decimal numbers (e.g.
 * 24.5 → 2450n); a test in this folder can cross-check them against the JSON.
 */
import type { MinorUnits } from './types'

interface FixtureMember {
  readonly id: string
  readonly order: number
  /** Shares splits only. */
  readonly shares?: bigint
  /** Percentage splits only: a decimal string, as the form would send it. */
  readonly percent?: string
  /** Exact splits only. */
  readonly amountMinor?: MinorUnits
}

export interface FmExpenseFixture {
  readonly expenseId: string
  readonly description: string
  readonly currency: 'USD' | 'JPY'
  readonly totalMinor: MinorUnits
  readonly payerId: string
  readonly splitType: 'equal' | 'shares' | 'percent' | 'exact'
  readonly members: readonly FixtureMember[]
  readonly fmSplits: Readonly<Record<string, MinorUnits>>
}

/** $24.50 / 4 (Office Lunch Crew, exp_202). */
export const coffeeRun: FmExpenseFixture = {
  expenseId: 'exp_202',
  description: 'Morning coffee run',
  currency: 'USD',
  totalMinor: 2450n,
  payerId: 'mem_noah',
  splitType: 'equal',
  members: [
    { id: 'mem_mia', order: 0 },
    { id: 'mem_noah', order: 1 },
    { id: 'mem_priya', order: 2 },
    { id: 'mem_ethan', order: 3 },
  ],
  fmSplits: { mem_mia: 613n, mem_noah: 613n, mem_priya: 612n, mem_ethan: 612n },
}

/** $142.37 / 3 (Apartment 4B, exp_102). */
export const electricity: FmExpenseFixture = {
  expenseId: 'exp_102',
  description: 'January electricity',
  currency: 'USD',
  totalMinor: 14237n,
  payerId: 'mem_casey',
  splitType: 'equal',
  members: [
    { id: 'mem_riley', order: 0 },
    { id: 'mem_casey', order: 1 },
    { id: 'mem_drew', order: 2 },
  ],
  fmSplits: { mem_riley: 4746n, mem_casey: 4746n, mem_drew: 4745n },
}

/** $34.99 / 5 (Camping Weekend, exp_405). */
export const coolerAndIce: FmExpenseFixture = {
  expenseId: 'exp_405',
  description: 'Cooler and ice',
  currency: 'USD',
  totalMinor: 3499n,
  payerId: 'mem_rachel',
  splitType: 'equal',
  members: [
    { id: 'mem_jake', order: 0 },
    { id: 'mem_lily', order: 1 },
    { id: 'mem_omar', order: 2 },
    { id: 'mem_rachel', order: 3 },
    { id: 'mem_dev', order: 4 },
  ],
  fmSplits: {
    mem_jake: 700n,
    mem_lily: 700n,
    mem_omar: 700n,
    mem_rachel: 700n,
    mem_dev: 699n,
  },
}

/** ¥4,850 / 4 (Trip to Japan, exp_006). JPY has 0 decimals. */
export const fushimiInari: FmExpenseFixture = {
  expenseId: 'exp_006',
  description: 'Fushimi Inari snacks & drinks',
  currency: 'JPY',
  totalMinor: 4850n,
  payerId: 'mem_jordan',
  splitType: 'equal',
  members: [
    { id: 'mem_alex', order: 0 },
    { id: 'mem_jordan', order: 1 },
    { id: 'mem_sam', order: 2 },
    { id: 'mem_taylor', order: 3 },
  ],
  fmSplits: {
    mem_alex: 1213n,
    mem_jordan: 1213n,
    mem_sam: 1212n,
    mem_taylor: 1212n,
  },
}

/** $65.40 gas, exact split, the driver pays $0 (Camping Weekend, exp_404). */
export const gasDriverZero: FmExpenseFixture = {
  expenseId: 'exp_404',
  description: 'Gas for the drive',
  currency: 'USD',
  totalMinor: 6540n,
  payerId: 'mem_jake',
  splitType: 'exact',
  members: [
    { id: 'mem_jake', order: 0, amountMinor: 0n },
    { id: 'mem_lily', order: 1, amountMinor: 1635n },
    { id: 'mem_omar', order: 2, amountMinor: 1635n },
    { id: 'mem_rachel', order: 3, amountMinor: 1635n },
    { id: 'mem_dev', order: 4, amountMinor: 1635n },
  ],
  fmSplits: {
    mem_jake: 0n,
    mem_lily: 1635n,
    mem_omar: 1635n,
    mem_rachel: 1635n,
    mem_dev: 1635n,
  },
}

/** ¥42,600, shares 2:2:1:1 (Trip to Japan, exp_012). */
export const izakayaShares: FmExpenseFixture = {
  expenseId: 'exp_012',
  description: 'Izakaya dinner in Dotonbori',
  currency: 'JPY',
  totalMinor: 42600n,
  payerId: 'mem_alex',
  splitType: 'shares',
  members: [
    { id: 'mem_alex', order: 0, shares: 2n },
    { id: 'mem_jordan', order: 1, shares: 2n },
    { id: 'mem_sam', order: 2, shares: 1n },
    { id: 'mem_taylor', order: 3, shares: 1n },
  ],
  fmSplits: {
    mem_alex: 14200n,
    mem_jordan: 14200n,
    mem_sam: 7100n,
    mem_taylor: 7100n,
  },
}

/** $89.20, 30/20/30/20 percent (Office Lunch Crew, exp_207). */
export const sushiPercent: FmExpenseFixture = {
  expenseId: 'exp_207',
  description: 'Sushi lunch',
  currency: 'USD',
  totalMinor: 8920n,
  payerId: 'mem_priya',
  splitType: 'percent',
  members: [
    { id: 'mem_mia', order: 0, percent: '30' },
    { id: 'mem_noah', order: 1, percent: '20' },
    { id: 'mem_priya', order: 2, percent: '30' },
    { id: 'mem_ethan', order: 3, percent: '20' },
  ],
  fmSplits: {
    mem_mia: 2676n,
    mem_noah: 1784n,
    mem_priya: 2676n,
    mem_ethan: 1784n,
  },
}

export const fmFixtures: readonly FmExpenseFixture[] = [
  coffeeRun,
  electricity,
  coolerAndIce,
  fushimiInari,
  gasDriverZero,
  izakayaShares,
  sushiPercent,
]
