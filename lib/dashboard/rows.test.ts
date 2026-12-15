import {
  buildActivity,
  parseBalanceRow,
  parseExpenseRow,
  parseGroupRow,
  parseMemberRow,
  parseSettlementRow,
  parseSplitRow,
  sortGroups,
} from './rows'

const expenseRow = {
  id: 'e1',
  description: 'Shinjuku hotel (3 nights)',
  payer_member_id: 'm1',
  occurred_on: '2024-03-18',
  created_at: '2024-03-18T14:00:00+00:00',
  amount_minor: '84000',
  currency: 'JPY',
  group_amount_minor: '56280',
  fx_rate: '0.0067',
  split_type: 'equal',
  recurring_badge: null,
  notes: null,
  category: { name: 'Accommodation', icon: 'bed' },
}

const settlementRow = {
  id: 's1',
  from_member: 'm2',
  to_member: 'm1',
  occurred_on: '2024-03-24',
  created_at: '2024-03-24T21:00:00+00:00',
  amount_minor: '15000',
  currency: 'USD',
  group_amount_minor: '15000',
  note: null,
}

describe('amounts arrive as text', () => {
  it('parses bigint text exactly, beyond Number precision', () => {
    const row = parseBalanceRow({
      member_id: 'm1',
      paid_minor: '9223372036854775807',
      owed_minor: '0',
      settled_out_minor: '0',
      settled_in_minor: '0',
      net_minor: '-9223372036854775807',
    })
    expect(row.paid).toBe(9223372036854775807n)
    expect(row.net).toBe(-9223372036854775807n)
  })

  it('rejects a JS number, which may already have lost digits', () => {
    expect(() =>
      parseExpenseRow({ ...expenseRow, amount_minor: 84000 }),
    ).toThrow()
    expect(() =>
      parseBalanceRow({
        member_id: 'm1',
        paid_minor: 1,
        owed_minor: '0',
        settled_out_minor: '0',
        settled_in_minor: '0',
        net_minor: '0',
      }),
    ).toThrow()
  })

  it('rejects fractions and garbage', () => {
    expect(() =>
      parseExpenseRow({ ...expenseRow, amount_minor: '1.5' }),
    ).toThrow()
    expect(() =>
      parseExpenseRow({ ...expenseRow, amount_minor: 'abc' }),
    ).toThrow()
  })

  it('rejects an unsupported currency', () => {
    expect(() => parseExpenseRow({ ...expenseRow, currency: 'XXX' })).toThrow()
  })

  it('parses an expense', () => {
    expect(parseExpenseRow(expenseRow)).toMatchObject({
      kind: 'expense',
      amount: 84000n,
      currency: 'JPY',
      groupAmount: 56280n,
      fxRate: '0.0067',
      category: { name: 'Accommodation', icon: 'bed' },
    })
  })

  it('parses a settlement', () => {
    expect(parseSettlementRow(settlementRow)).toMatchObject({
      kind: 'settlement',
      from: 'm2',
      to: 'm1',
      amount: 15000n,
      groupAmount: 15000n,
    })
  })

  it('parses a split, a $0 share included', () => {
    expect(
      parseSplitRow({
        expense_id: 'e1',
        member_id: 'm1',
        share_minor: '0',
        owed_minor: '0',
      }),
    ).toEqual({ expenseId: 'e1', memberId: 'm1', share: 0n, owed: 0n })
  })

  it('parses a member and a group', () => {
    expect(
      parseMemberRow(
        {
          id: 'm1',
          user_id: 'u1',
          display_name: 'Alex Chen',
          avatar_color: '#6366F1',
          sort_order: 0,
          removed_at: null,
        },
        'u1',
      ),
    ).toEqual({
      id: 'm1',
      name: 'Alex Chen',
      color: '#6366F1',
      sortOrder: 0,
      removed: false,
      isYou: true,
    })
    expect(
      parseGroupRow({
        id: 'g1',
        name: 'Trip to Japan',
        description: null,
        default_currency: 'USD',
        created_at: '2024-03-15T09:00:00+00:00',
      }),
    ).toEqual({
      id: 'g1',
      name: 'Trip to Japan',
      description: null,
      currency: 'USD',
      createdAt: '2024-03-15T09:00:00+00:00',
    })
  })
})

describe('buildActivity', () => {
  const e = (id: string, occurred_on: string, created_at: string) =>
    parseExpenseRow({ ...expenseRow, id, occurred_on, created_at })
  const s = (id: string, occurred_on: string, created_at: string) =>
    parseSettlementRow({ ...settlementRow, id, occurred_on, created_at })

  it('merges newest first: date, then time, then id', () => {
    const items = buildActivity(
      [
        e('a', '2024-03-24', '2024-03-24T08:30:00+00:00'),
        e('b', '2024-03-27', '2024-03-27T20:00:00+00:00'),
        e('d', '2024-03-24', '2024-03-24T16:00:00+00:00'),
        e('c', '2024-03-24', '2024-03-24T16:00:00+00:00'),
      ],
      [s('s', '2024-03-24', '2024-03-24T21:00:00+00:00')],
      [],
    )
    expect(items.map((i) => i.id)).toEqual(['b', 's', 'c', 'd', 'a'])
  })

  it("attaches each expense's splits", () => {
    const [item] = buildActivity(
      [e('a', '2024-03-24', '2024-03-24T08:30:00+00:00')],
      [],
      [
        { expenseId: 'a', memberId: 'm1', share: 1n, owed: 1n },
        { expenseId: 'other', memberId: 'm1', share: 2n, owed: 2n },
      ],
    )
    expect(item.kind === 'expense' && item.splits).toEqual([
      { expenseId: 'a', memberId: 'm1', share: 1n, owed: 1n },
    ])
  })
})

describe('sortGroups', () => {
  it('orders newest first, id breaking ties', () => {
    const g = (id: string, createdAt: string) => ({ id, createdAt })
    expect(
      sortGroups([
        g('apt', '2024-01-01T00:00:00+00:00'),
        g('z', '2024-03-15T09:00:00+00:00'),
        g('japan', '2024-03-15T09:00:00+00:00'),
        g('camping', '2024-03-01T12:00:00+00:00'),
      ]).map((x) => x.id),
    ).toEqual(['japan', 'z', 'camping', 'apt'])
  })
})
