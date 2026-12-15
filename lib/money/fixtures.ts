/**
 * The FM edge-case expenses from data/sample-groups.json, in minor units.
 *
 * `members` lists everyone in the split (ids from FM_MEMBER_IDS), with
 * `order` = the member's index in the group's `members` array. `fmSplits` is what the FM data states for
 * each member. The spec says the seed data "doesn't guarantee one fixed rule"
 * for the leftover unit, so `fmSplits` is FM's answer, not automatically
 * ours: Avi decides which ones to assert against.
 *
 * Amounts were converted by hand from the JSON's decimal numbers (e.g.
 * 24.5 → 2450n); a test in this folder can cross-check them against the JSON.
 */
import type { MinorUnits } from './types'

/**
 * allocate requires canonical lowercase UUIDs, so each FM member id maps to
 * a fixed UUID, numbered group by group in member order (so id order
 * agrees with `order`). A test of the id tie-break should build its own
 * parts rather than rely on these.
 */
export const FM_MEMBER_IDS = {
  mem_alex: '00000000-0000-4000-8000-000000000001',
  mem_jordan: '00000000-0000-4000-8000-000000000002',
  mem_sam: '00000000-0000-4000-8000-000000000003',
  mem_taylor: '00000000-0000-4000-8000-000000000004',
  mem_riley: '00000000-0000-4000-8000-000000000005',
  mem_casey: '00000000-0000-4000-8000-000000000006',
  mem_drew: '00000000-0000-4000-8000-000000000007',
  mem_mia: '00000000-0000-4000-8000-000000000008',
  mem_noah: '00000000-0000-4000-8000-000000000009',
  mem_priya: '00000000-0000-4000-8000-00000000000a',
  mem_ethan: '00000000-0000-4000-8000-00000000000b',
  mem_jake: '00000000-0000-4000-8000-00000000000c',
  mem_lily: '00000000-0000-4000-8000-00000000000d',
  mem_omar: '00000000-0000-4000-8000-00000000000e',
  mem_rachel: '00000000-0000-4000-8000-00000000000f',
  mem_dev: '00000000-0000-4000-8000-000000000010',
} as const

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
  payerId: FM_MEMBER_IDS.mem_noah,
  splitType: 'equal',
  members: [
    { id: FM_MEMBER_IDS.mem_mia, order: 0 },
    { id: FM_MEMBER_IDS.mem_noah, order: 1 },
    { id: FM_MEMBER_IDS.mem_priya, order: 2 },
    { id: FM_MEMBER_IDS.mem_ethan, order: 3 },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_mia]: 613n,
    [FM_MEMBER_IDS.mem_noah]: 613n,
    [FM_MEMBER_IDS.mem_priya]: 612n,
    [FM_MEMBER_IDS.mem_ethan]: 612n,
  },
}

/** $142.37 / 3 (Apartment 4B, exp_102). */
export const electricity: FmExpenseFixture = {
  expenseId: 'exp_102',
  description: 'January electricity',
  currency: 'USD',
  totalMinor: 14237n,
  payerId: FM_MEMBER_IDS.mem_casey,
  splitType: 'equal',
  members: [
    { id: FM_MEMBER_IDS.mem_riley, order: 0 },
    { id: FM_MEMBER_IDS.mem_casey, order: 1 },
    { id: FM_MEMBER_IDS.mem_drew, order: 2 },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_riley]: 4746n,
    [FM_MEMBER_IDS.mem_casey]: 4746n,
    [FM_MEMBER_IDS.mem_drew]: 4745n,
  },
}

/** $34.99 / 5 (Camping Weekend, exp_405). */
export const coolerAndIce: FmExpenseFixture = {
  expenseId: 'exp_405',
  description: 'Cooler and ice',
  currency: 'USD',
  totalMinor: 3499n,
  payerId: FM_MEMBER_IDS.mem_rachel,
  splitType: 'equal',
  members: [
    { id: FM_MEMBER_IDS.mem_jake, order: 0 },
    { id: FM_MEMBER_IDS.mem_lily, order: 1 },
    { id: FM_MEMBER_IDS.mem_omar, order: 2 },
    { id: FM_MEMBER_IDS.mem_rachel, order: 3 },
    { id: FM_MEMBER_IDS.mem_dev, order: 4 },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_jake]: 700n,
    [FM_MEMBER_IDS.mem_lily]: 700n,
    [FM_MEMBER_IDS.mem_omar]: 700n,
    [FM_MEMBER_IDS.mem_rachel]: 700n,
    [FM_MEMBER_IDS.mem_dev]: 699n,
  },
}

/** ¥4,850 / 4 (Trip to Japan, exp_006). JPY has 0 decimals. */
export const fushimiInari: FmExpenseFixture = {
  expenseId: 'exp_006',
  description: 'Fushimi Inari snacks & drinks',
  currency: 'JPY',
  totalMinor: 4850n,
  payerId: FM_MEMBER_IDS.mem_jordan,
  splitType: 'equal',
  members: [
    { id: FM_MEMBER_IDS.mem_alex, order: 0 },
    { id: FM_MEMBER_IDS.mem_jordan, order: 1 },
    { id: FM_MEMBER_IDS.mem_sam, order: 2 },
    { id: FM_MEMBER_IDS.mem_taylor, order: 3 },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_alex]: 1213n,
    [FM_MEMBER_IDS.mem_jordan]: 1213n,
    [FM_MEMBER_IDS.mem_sam]: 1212n,
    [FM_MEMBER_IDS.mem_taylor]: 1212n,
  },
}

/** $65.40 gas, exact split, the driver pays $0 (Camping Weekend, exp_404). */
export const gasDriverZero: FmExpenseFixture = {
  expenseId: 'exp_404',
  description: 'Gas for the drive',
  currency: 'USD',
  totalMinor: 6540n,
  payerId: FM_MEMBER_IDS.mem_jake,
  splitType: 'exact',
  members: [
    { id: FM_MEMBER_IDS.mem_jake, order: 0, amountMinor: 0n },
    { id: FM_MEMBER_IDS.mem_lily, order: 1, amountMinor: 1635n },
    { id: FM_MEMBER_IDS.mem_omar, order: 2, amountMinor: 1635n },
    { id: FM_MEMBER_IDS.mem_rachel, order: 3, amountMinor: 1635n },
    { id: FM_MEMBER_IDS.mem_dev, order: 4, amountMinor: 1635n },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_jake]: 0n,
    [FM_MEMBER_IDS.mem_lily]: 1635n,
    [FM_MEMBER_IDS.mem_omar]: 1635n,
    [FM_MEMBER_IDS.mem_rachel]: 1635n,
    [FM_MEMBER_IDS.mem_dev]: 1635n,
  },
}

/** ¥42,600, shares 2:2:1:1 (Trip to Japan, exp_012). */
export const izakayaShares: FmExpenseFixture = {
  expenseId: 'exp_012',
  description: 'Izakaya dinner in Dotonbori',
  currency: 'JPY',
  totalMinor: 42600n,
  payerId: FM_MEMBER_IDS.mem_alex,
  splitType: 'shares',
  members: [
    { id: FM_MEMBER_IDS.mem_alex, order: 0, shares: 2n },
    { id: FM_MEMBER_IDS.mem_jordan, order: 1, shares: 2n },
    { id: FM_MEMBER_IDS.mem_sam, order: 2, shares: 1n },
    { id: FM_MEMBER_IDS.mem_taylor, order: 3, shares: 1n },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_alex]: 14200n,
    [FM_MEMBER_IDS.mem_jordan]: 14200n,
    [FM_MEMBER_IDS.mem_sam]: 7100n,
    [FM_MEMBER_IDS.mem_taylor]: 7100n,
  },
}

/** $89.20, 30/20/30/20 percent (Office Lunch Crew, exp_207). */
export const sushiPercent: FmExpenseFixture = {
  expenseId: 'exp_207',
  description: 'Sushi lunch',
  currency: 'USD',
  totalMinor: 8920n,
  payerId: FM_MEMBER_IDS.mem_priya,
  splitType: 'percent',
  members: [
    { id: FM_MEMBER_IDS.mem_mia, order: 0, percent: '30' },
    { id: FM_MEMBER_IDS.mem_noah, order: 1, percent: '20' },
    { id: FM_MEMBER_IDS.mem_priya, order: 2, percent: '30' },
    { id: FM_MEMBER_IDS.mem_ethan, order: 3, percent: '20' },
  ],
  fmSplits: {
    [FM_MEMBER_IDS.mem_mia]: 2676n,
    [FM_MEMBER_IDS.mem_noah]: 1784n,
    [FM_MEMBER_IDS.mem_priya]: 2676n,
    [FM_MEMBER_IDS.mem_ethan]: 1784n,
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
