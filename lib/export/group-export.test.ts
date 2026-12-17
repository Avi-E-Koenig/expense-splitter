import { describe, expect, it } from 'vitest'
import { DEFAULT_FILTERS } from '@/lib/dashboard/filters'
import type { ExpenseItem, Member } from '@/lib/dashboard/rows'
import {
  expenseGroupAmount,
  exportFilename,
  groupExpensesCsv,
} from './group-export'

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (n: number, name: string, removed = false): Member => ({
  id: id(n),
  name,
  color: '#000000',
  sortOrder: n,
  removed,
  isYou: n === 1,
  linked: false,
  accountDeleted: false,
  invitePending: false,
})
const expense = (over: Partial<ExpenseItem>): ExpenseItem => ({
  kind: 'expense',
  id: id(500),
  description: 'Dinner',
  payerId: id(1),
  occurredOn: '2024-03-20',
  createdAt: '2024-03-20T10:00:00Z',
  amount: 3000n,
  currency: 'USD',
  groupAmount: 3000n,
  fxRate: '1',
  splitType: 'equal',
  version: 1,
  recurring: null,
  notes: null,
  category: { name: 'Food & Drink', icon: 'utensils' },
  splits: [
    { expenseId: id(500), memberId: id(1), share: 1500n, owed: 1500n },
    { expenseId: id(500), memberId: id(2), share: 1500n, owed: 1500n },
  ],
  ...over,
})

describe('exportFilename', () => {
  it('names the group and the date scope', () => {
    expect(exportFilename('Trip to Japan', DEFAULT_FILTERS)).toBe(
      'trip-to-japan.csv',
    )
    expect(
      exportFilename('Trip to Japan', {
        ...DEFAULT_FILTERS,
        from: '2024-03-01',
        to: '2024-03-31',
      }),
    ).toBe('trip-to-japan_2024-03-01_2024-03-31.csv')
    expect(
      exportFilename('Trip to Japan', {
        ...DEFAULT_FILTERS,
        from: '2024-03-01',
      }),
    ).toBe('trip-to-japan_from-2024-03-01.csv')
    expect(
      exportFilename('Trip to Japan', { ...DEFAULT_FILTERS, to: '2024-03-31' }),
    ).toBe('trip-to-japan_to-2024-03-31.csv')
  })

  it('says _filtered when a non-date filter applies', () => {
    expect(
      exportFilename('Trip to Japan', {
        ...DEFAULT_FILTERS,
        category: 'Food & Drink',
      }),
    ).toBe('trip-to-japan_filtered.csv')
    expect(
      exportFilename('Trip to Japan', {
        ...DEFAULT_FILTERS,
        from: '2024-03-01',
        member: id(2),
      }),
    ).toBe('trip-to-japan_from-2024-03-01_filtered.csv')
  })

  it('keeps only safe filename characters, with a fallback', () => {
    expect(exportFilename('Café "Crème" / Ñandú', DEFAULT_FILTERS)).toBe(
      'cafe-creme-nandu.csv',
    )
    expect(exportFilename('東京', DEFAULT_FILTERS)).toBe('group.csv')
    expect(exportFilename('x'.repeat(200), DEFAULT_FILTERS)).toBe(
      `${'x'.repeat(60)}.csv`,
    )
  })
})

describe('groupExpensesCsv', () => {
  it('writes expenses only, with a column for each active member and any removed one who appears', () => {
    const members = [
      member(1, 'Alex'),
      member(2, 'Ben'),
      member(3, 'Cara', true), // removed, in no expense: no column
      member(4, 'Dee', true), // removed, a payer: a column
    ]
    const csv = groupExpensesCsv('USD', members, [
      expense({}),
      expense({
        id: id(501),
        description: '=HYPERLINK("x")',
        payerId: id(4),
        splitType: 'shares',
        splits: [
          { expenseId: id(501), memberId: id(1), share: 0n, owed: 0n },
          { expenseId: id(501), memberId: id(4), share: 3000n, owed: 3000n },
        ],
      }),
    ])
    const lines = csv.replace(/^﻿/, '').split('\r\n')
    expect(lines[0]).toBe(
      'Date,Description,Amount,Currency,Amount (USD),Category,Paid by,Split type,Alex,Ben,Dee',
    )
    expect(lines[1]).toBe(
      '2024-03-20,Dinner,30.00,USD,30.00,Food & Drink,Alex,Equal,15.00,15.00,',
    )
    expect(lines[2]).toBe(
      `2024-03-20,"'=HYPERLINK(""x"")",30.00,USD,30.00,Food & Drink,Dee,Shares,0.00,,30.00`,
    )
    expect(lines[3]).toBe('')
  })

  it('keeps a deleted account’s stored name, marked, in its column and as payer (#28)', () => {
    const members = [
      member(1, 'Alex'),
      { ...member(2, 'Ben'), accountDeleted: true },
    ]
    const csv = groupExpensesCsv('USD', members, [expense({ payerId: id(2) })])
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n')
    expect(lines[0]).toBe(
      'Date,Description,Amount,Currency,Amount (USD),Category,Paid by,Split type,Alex,Ben (deleted account)',
    )
    expect(lines[1]).toBe(
      '2024-03-20,Dinner,30.00,USD,30.00,Food & Drink,Ben (deleted account),Equal,15.00,15.00',
    )
  })
})

describe('expenseGroupAmount', () => {
  it('is the stored group amount (currency epoch 0)', () => {
    expect(
      expenseGroupAmount(
        expense({ amount: 42600n, currency: 'JPY', groupAmount: 28542n }),
      ),
    ).toBe(28542n)
  })
})

describe('groupExpensesCsv in a foreign-currency expense', () => {
  it('writes the original amount and currency, then the group amount in the group’s minor units', () => {
    const csv = groupExpensesCsv(
      'KWD',
      [member(1, 'Alex'), member(2, 'Ben')],
      [
        expense({
          amount: 42600n,
          currency: 'JPY',
          groupAmount: 85_200n,
          fxRate: '0.002',
          splits: [
            {
              expenseId: id(500),
              memberId: id(1),
              share: 21300n,
              owed: 42_600n,
            },
            {
              expenseId: id(500),
              memberId: id(2),
              share: 21300n,
              owed: 42_600n,
            },
          ],
        }),
      ],
    )
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n')
    expect(lines[0]).toBe(
      'Date,Description,Amount,Currency,Amount (KWD),Category,Paid by,Split type,Alex,Ben',
    )
    expect(lines[1]).toBe(
      '2024-03-20,Dinner,42600,JPY,85.200,Food & Drink,Alex,Equal,21300,21300',
    )
  })
})
