// @vitest-environment node
import type { ExpenseItem, SettlementItem } from '@/lib/dashboard/rows'
import type { EntryContext } from '@/lib/expenses/types'
import {
  conflictChanges,
  draftFromExpense,
  editBlock,
  editContext,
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

describe('editBlock', () => {
  it('allows an equal expense in the group currency', () => {
    expect(editBlock(item, ctx)).toBeNull()
  })
  it.each([
    ['no version yet', { version: null }, /not available yet/],
    ['another currency', { currency: 'JPY' as const }, /in JPY/],
    ['an unequal split', { splitType: 'exact' as const }, /unequal split/],
  ])('blocks %s', (_, patch, reason) => {
    expect(editBlock({ ...item, ...patch }, ctx)).toMatch(reason)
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
    })
  })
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
      settledSince(item, [
        item,
        settlement('2024-03-09T00:00:00Z'),
        settlement('2024-03-11T00:00:00Z'),
        settlement('2024-03-12T00:00:00Z'),
      ]),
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
  })
})
