// @vitest-environment node
import { ledgerSummary } from '@/lib/dashboard/activity-page'
import type { ExpenseItem, SettlementItem } from '@/lib/dashboard/rows'
import type { EntryContext } from '@/lib/expenses/types'
import {
  conflictChanges,
  draftFromExpense,
  editBlock,
  editContext,
  keptRate,
  settledSince,
} from './edit-draft'

const ctx: EntryContext = {
  userId: 'u',
  groupId: 'g',
  currency: 'USD',
  meId: 'a',
  today: '2024-12-31',
  members: [
    { id: 'a', name: 'Alex', order: 0, active: true },
    { id: 'b', name: 'Blair', order: 1, active: true },
    { id: 'c', name: 'Casey', order: 2, active: false },
    { id: 'd', name: 'Dana', order: 3, active: false },
  ],
  categories: [
    { id: 'cat-food', name: 'Food & Drink' },
    { id: 'cat-gear', name: 'Gear' },
  ],
}

const item: ExpenseItem = {
  kind: 'expense',
  id: 'e1',
  description: 'Dinner',
  payerId: 'a',
  occurredOn: '2024-03-10',
  createdAt: '2024-03-10T10:00:00Z',
  amount: 1250n,
  currency: 'USD',
  groupAmount: 1250n,
  fxRate: '1',
  splitType: 'equal',
  recurring: null,
  notes: null,
  category: { name: 'Food & Drink', icon: 'utensils' },
  splits: [
    { expenseId: 'e1', memberId: 'a', share: 625n, owed: 625n },
    { expenseId: 'e1', memberId: 'c', share: 625n, owed: 625n },
  ],
  version: 2,
}

/** The same expense as an exact 10.00 / 2.50 split, as the snapshot has it. */
const exactItem: ExpenseItem = {
  ...item,
  splitType: 'exact',
  splits: [
    { ...item.splits[0]!, share: 1000n, owed: 1000n, inputValue: '10.00' },
    { ...item.splits[1]!, share: 250n, owed: 250n, inputValue: '2.5' },
  ],
}
const ALL = ['equal', 'exact', 'percentage', 'shares'] as const

describe('editBlock', () => {
  it('allows an equal expense in the group currency', () => {
    expect(editBlock(item, ctx)).toBeNull()
    expect(editBlock(item, { ...ctx, splitTypes: ['equal'] })).toBeNull()
  })
  it('allows another currency (#165): its saved rate is kept', () => {
    expect(editBlock({ ...item, currency: 'JPY' }, ctx)).toBeNull()
  })
  it.each([
    ['exact', '10.00', '2.5'],
    ['percentage', '80', '20'],
    ['shares', '4', '1'],
  ] as const)(
    'allows %s only when capabilities.split_types lists it',
    (splitType, x, y) => {
      const e: ExpenseItem = {
        ...exactItem,
        splitType,
        splits: [
          { ...exactItem.splits[0]!, inputValue: x },
          { ...exactItem.splits[1]!, inputValue: y },
        ],
      }
      expect(editBlock(e, { ...ctx, splitTypes: ALL })).toBeNull()
      expect(editBlock(e, { ...ctx, splitTypes: ['equal', splitType] })).toBe(
        null,
      )
      const only = 'Only equal splits can be edited for now.'
      // No capabilities (an older RPC): equal only.
      expect(editBlock(e, ctx)).toBe(only)
      expect(editBlock(e, { ...ctx, splitTypes: ['equal'] })).toBe(only)
      expect(
        editBlock(e, {
          ...ctx,
          splitTypes: ALL.filter((t) => t !== splitType),
        }),
      ).toBe(only)
    },
  )
  it.each([
    ['missing', undefined],
    ['null', null],
    ['not a number', 'ten'],
    ['finer than the currency', '10.005'],
  ])('blocks a stored split it cannot show (input %s)', (_, inputValue) => {
    const e: ExpenseItem = {
      ...exactItem,
      splits: [{ ...exactItem.splits[0]!, inputValue }, exactItem.splits[1]!],
    }
    expect(editBlock(e, { ...ctx, splitTypes: ALL })).toBe(
      "This expense's split can't be edited yet.",
    )
  })
})

describe('editContext', () => {
  it('keeps a removed member who is on the expense, and only them', () => {
    const got = editContext(ctx, item)
    expect(got.members.map((m) => [m.id, m.active])).toEqual([
      ['a', true],
      ['b', true],
      ['c', true],
      ['d', false],
    ])
  })
})

describe('draftFromExpense', () => {
  it('opens the expense as it is saved', () => {
    expect(draftFromExpense(item, ctx)).toEqual({
      amount: '12.50',
      description: 'Dinner',
      payerId: 'a',
      participantIds: ['a', 'c'],
      occurredOn: '2024-03-10',
      categoryId: 'cat-food',
      notes: '',
      splitType: 'equal',
      splitInputs: {},
      // Explicit, so a rebase can't move it (#165).
      currency: 'USD',
      manualRate: '',
    })
  })
})

describe('draftFromExpense, non-equal splits', () => {
  it.each([
    ['exact', ['10.00', '2.5'], { a: '10.00', c: '2.50' }],
    ['percentage', ['80.50', '19.5'], { a: '80.5', c: '19.5' }],
    ['shares', ['4', '1.000'], { a: '4', c: '1' }],
  ] as const)(
    'opens a %s split with its stored inputs, as the form shows them',
    (splitType, [x, y], inputs) => {
      const e: ExpenseItem = {
        ...exactItem,
        splitType,
        splits: [
          { ...exactItem.splits[0]!, inputValue: x },
          { ...exactItem.splits[1]!, inputValue: y },
        ],
      }
      expect(draftFromExpense(e, ctx)).toMatchObject({
        splitType,
        splitInputs: inputs,
        participantIds: ['a', 'c'],
      })
    },
  )
})

describe('settledSince', () => {
  const settlement = (createdAt: string): SettlementItem => ({
    kind: 'settlement',
    id: createdAt,
    from: 'b',
    to: 'a',
    occurredOn: '2024-03-11',
    createdAt,
    amount: 100n,
    currency: 'USD',
    groupAmount: 100n,
    note: null,
  })
  it('counts settlements recorded after the expense', () => {
    expect(
      settledSince(
        item,
        ledgerSummary([
          item,
          settlement('2024-03-09T00:00:00Z'),
          settlement('2024-03-11T00:00:00Z'),
          settlement('2024-03-12T00:00:00Z'),
        ]).settlementTimes,
      ),
    ).toBe(2)
  })
})

describe('conflictChanges', () => {
  it('lists what the latest version holds that saving mine would overwrite', () => {
    const latest: ExpenseItem = {
      ...item,
      description: 'Dinner at Ichiran',
      amount: 1400n,
      groupAmount: 1400n,
      notes: 'tip included',
      version: 3,
    }
    const mine = { ...draftFromExpense(item, ctx), categoryId: 'cat-gear' }
    expect(conflictChanges(latest, mine, editContext(ctx, item))).toEqual([
      { label: 'Amount', latest: '$14.00', mine: '$12.50' },
      { label: 'Description', latest: 'Dinner at Ichiran', mine: 'Dinner' },
      { label: 'Category', latest: 'Food & Drink', mine: 'Gear' },
      { label: 'Notes', latest: 'tip included', mine: '(none)' },
    ])
  })

  it.each(['', '2024-13-45', 'soon'])(
    'shows a date the form holds mid-edit (%j) without formatting it',
    (occurredOn) => {
      const mine = { ...draftFromExpense(item, ctx), occurredOn }
      expect(conflictChanges(item, mine, ctx)).toEqual([
        {
          label: 'Date',
          latest: 'Mar 10, 2024',
          mine: occurredOn === '' ? '(none)' : occurredOn,
        },
      ])
    },
  )

  it('is empty when the form already matches the latest', () => {
    expect(conflictChanges(item, draftFromExpense(item, ctx), ctx)).toEqual([])
    expect(
      conflictChanges(exactItem, draftFromExpense(exactItem, ctx), ctx),
    ).toEqual([])
  })

  it('shows a split change: method and per-member values', () => {
    const mine = {
      ...draftFromExpense(exactItem, ctx),
      // Typed differently, same value: not a change on its own.
      splitInputs: { a: '10', c: '2.5' },
    }
    expect(conflictChanges(exactItem, mine, ctx)).toEqual([])
    expect(
      conflictChanges(
        exactItem,
        { ...mine, splitInputs: { a: '7.50', c: '5' } },
        ctx,
      ),
    ).toEqual([
      {
        label: 'Split',
        latest: 'Exact amounts: Alex 10.00, Casey 2.50',
        mine: 'Exact amounts: Alex 7.50, Casey 5.00',
      },
    ])
    expect(conflictChanges(item, mine, ctx)).toEqual([
      {
        label: 'Split',
        latest: 'Equally',
        mine: 'Exact amounts: Alex 10.00, Casey 2.50',
      },
    ])
  })
})

describe('an expense in another currency (#165)', () => {
  const eur: ExpenseItem = {
    ...item,
    currency: 'EUR',
    amount: 1000n,
    groupAmount: 1250n,
    fxRate: '1.25',
    fxQuote: 'USD',
    fx: {
      source: 'market',
      providerTs: '2024-03-10T00:00:00Z',
      staleAtSave: true,
    },
  }

  it('keptRate: the saved rate and its provenance; none in the group currency', () => {
    expect(keptRate(item, ctx)).toBeUndefined()
    expect(keptRate(eur, ctx)).toEqual({
      currency: 'EUR',
      rate: '1.25',
      quote: 'USD',
      source: 'market',
      providerTs: '2024-03-10T00:00:00Z',
      staleAtSave: true,
      // No epoch on an older read, before any rebase: today's.
      onward: { num: 1n, den: 1n },
      sameEpoch: true,
    })
    // A round trip (USD→EUR→USD): the codes match, the epochs don't.
    const trip = {
      ...ctx,
      currencyEpoch: 2,
      rebases: [
        { epoch: 2, from: 'EUR' as const, to: 'USD' as const, rate: '1.2' },
        { epoch: 1, from: 'USD' as const, to: 'EUR' as const, rate: '0.9' },
      ],
    }
    expect(keptRate({ ...eur, fxEpoch: 0 }, trip)?.onward).toEqual({
      num: 27n,
      den: 25n,
    })
    expect(keptRate({ ...eur, fxEpoch: 2 }, trip)?.onward).toEqual({
      num: 1n,
      den: 1n,
    })
    // No epoch on the row after a rebase: unknown, never assumed.
    expect(keptRate(eur, trip)?.onward).toBeNull()
    // Directness is the epochs', not the product's: an exact reciprocal
    // round trip multiplies to 1 and is still a change (#173).
    const reciprocal = {
      ...trip,
      rebases: [
        { epoch: 2, from: 'EUR' as const, to: 'USD' as const, rate: '1.25' },
        { epoch: 1, from: 'USD' as const, to: 'EUR' as const, rate: '0.8' },
      ],
    }
    const back = keptRate({ ...eur, fxEpoch: 0 }, reciprocal)!
    expect(back.onward).toEqual({ num: 1n, den: 1n })
    expect(back.sameEpoch).toBe(false)
    expect(keptRate({ ...eur, fxEpoch: 2 }, reciprocal)?.sameEpoch).toBe(true)
    expect(keptRate(eur, trip)?.sameEpoch).toBe(false)
    // An older read without a quote currency: the group's.
    const { fxQuote: _q, fx: _f, ...bare } = eur
    void _q
    void _f
    expect(keptRate(bare, ctx)).toMatchObject({
      quote: 'USD',
      source: null,
      staleAtSave: false,
    })
  })

  it('opens in its own currency with no typed rate', () => {
    expect(draftFromExpense(eur, ctx)).toMatchObject({
      amount: '10.00',
      currency: 'EUR',
      manualRate: '',
    })
    expect(draftFromExpense(item, ctx)).toMatchObject({ currency: 'USD' })
  })

  it('conflictChanges: amounts in each one’s currency, and the rate mine would save', () => {
    const latest: ExpenseItem = {
      ...eur,
      currency: 'GBP',
      fxRate: '1.3',
      version: 3,
    }
    const kept = draftFromExpense(eur, ctx)
    expect(conflictChanges(latest, kept, ctx)).toEqual([
      { label: 'Amount', latest: '£10.00', mine: '€10.00' },
      { label: 'Rate', latest: '1 GBP = 1.3 USD', mine: 'Market rate' },
    ])
    expect(
      conflictChanges(latest, { ...kept, manualRate: '1.5' }, ctx),
    ).toContainEqual({
      label: 'Rate',
      latest: '1 GBP = 1.3 USD',
      mine: '1 EUR = 1.5 USD',
    })
    // Same currency, nothing typed: theirs is kept, so no rate change.
    expect(
      conflictChanges(eur, { ...kept, description: 'x' }, ctx).map(
        (c) => c.label,
      ),
    ).toEqual(['Description'])
    // Back to the group currency.
    const usd = { ...kept, currency: undefined, manualRate: '' }
    expect(conflictChanges(eur, usd, ctx)).toEqual([
      { label: 'Amount', latest: '€10.00', mine: '$10.00' },
      { label: 'Rate', latest: '1 EUR = 1.25 USD', mine: '(none)' },
    ])
  })
})
