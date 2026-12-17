import {
  balancesByMember,
  buildActivity,
  LedgerError,
  parseBalanceRow,
  parseExpenseRow,
  parseGroupRow,
  parseMemberRow,
  parseSettlementRow,
  parseSplitRow,
  sortGroups,
  timestampMicros,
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
  version: 3,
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
      version: 3,
    })
  })

  it('refuses an expense without its version (#11)', () => {
    const old: Record<string, unknown> = { ...expenseRow }
    delete old.version
    expect(() => parseExpenseRow(old)).toThrow(/version/)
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

  it('keeps the currency a row’s rate is quoted in (#20), tolerating an older read', () => {
    expect(
      parseExpenseRow({ ...expenseRow, fx_quote_ccy: 'USD' }),
    ).toMatchObject({ fxRate: '0.0067', fxQuote: 'USD' })
    expect(
      parseSettlementRow({
        ...settlementRow,
        fx_rate: '1',
        fx_quote_ccy: 'USD',
      }),
    ).toMatchObject({ fxRate: '1', fxQuote: 'USD' })
    expect(parseExpenseRow(expenseRow).fxQuote).toBeUndefined()
    expect(parseSettlementRow(settlementRow).fxQuote).toBeUndefined()
    expect(() =>
      parseExpenseRow({ ...expenseRow, fx_quote_ccy: 'XXX' }),
    ).toThrow()
  })

  it('parses a row’s rate provenance, tolerating an older read (#12)', () => {
    const fx = {
      fx_source: 'market',
      fx_provider_ts: '2024-03-20T00:00:01+00:00',
      fx_stale_at_save: true,
    }
    expect(parseExpenseRow({ ...expenseRow, ...fx }).fx).toEqual({
      source: 'market',
      providerTs: '2024-03-20T00:00:01+00:00',
      staleAtSave: true,
    })
    expect(
      parseSettlementRow({ ...settlementRow, ...fx, fx_rate: '1.25' }),
    ).toMatchObject({ fxRate: '1.25', fx: { staleAtSave: true } })
    expect(parseExpenseRow(expenseRow).fx).toEqual({
      source: null,
      providerTs: null,
      staleAtSave: false,
    })
    expect(() =>
      parseExpenseRow({ ...expenseRow, ...fx, fx_source: 'client' }),
    ).toThrow(/fx_source/)
    expect(() =>
      parseExpenseRow({ ...expenseRow, ...fx, fx_stale_at_save: 'yes' }),
    ).toThrow(/fx_stale_at_save/)
    expect(() =>
      parseExpenseRow({ ...expenseRow, ...fx, fx_provider_ts: 'soon' }),
    ).toThrow(/fx_provider_ts/)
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
          account_deleted: false,
          invite_pending: false,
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
      linked: true,
      userId: 'u1',
      accountDeleted: false,
      invitePending: false,
    })
    // An unlinked member with an invite (#19): only the flag, no address.
    expect(
      parseMemberRow(
        {
          id: 'm2',
          user_id: null,
          display_name: 'Sam',
          avatar_color: '#14B8A6',
          sort_order: 1,
          removed_at: null,
          account_deleted: false,
          invite_pending: true,
        },
        'u1',
      ),
    ).toMatchObject({ isYou: false, linked: false, invitePending: true })
    // A missing or mistyped flag is an error, never a guess.
    const base = {
      id: 'm3',
      user_id: null,
      display_name: 'Kai',
      avatar_color: '#14B8A6',
      sort_order: 2,
      removed_at: null,
      account_deleted: false,
    }
    expect(() => parseMemberRow(base, 'u1')).toThrow('invite_pending')
    expect(() =>
      parseMemberRow({ ...base, invite_pending: 'true' }, 'u1'),
    ).toThrow('invite_pending')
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
      [],
    )
    expect(items.map((i) => i.id)).toEqual(['b', 's', 'c', 'd', 'a'])
  })

  it("attaches each expense's splits in member order (sort_order, then id)", () => {
    const m = (id: string, sortOrder: number) => ({
      id,
      name: id,
      color: '#000000',
      sortOrder,
      removed: false,
      isYou: false,
      linked: false,
      accountDeleted: false,
      invitePending: false,
    })
    const split = (expenseId: string, memberId: string) => ({
      expenseId,
      memberId,
      share: 1n,
      owed: 1n,
    })
    const [item] = buildActivity(
      [e('a', '2024-03-24', '2024-03-24T08:30:00+00:00')],
      [],
      [
        split('a', 'm-c'),
        split('other', 'm-a'),
        split('a', 'm-b2'),
        split('a', 'm-a'),
        split('a', 'm-b1'),
      ],
      [m('m-a', 0), m('m-b2', 1), m('m-b1', 1), m('m-c', 2)],
    )
    expect(
      item.kind === 'expense' && item.splits.map((x) => x.memberId),
    ).toEqual(['m-a', 'm-b1', 'm-b2', 'm-c'])
  })
})

describe('balancesByMember', () => {
  const member = (id: string) => ({
    id,
    name: id,
    color: '#000000',
    sortOrder: 0,
    removed: false,
    isYou: false,
    linked: false,
    accountDeleted: false,
    invitePending: false,
  })
  // A reconciled pair: paid - owed + settled out - settled in = net.
  const bal = (memberId: string, net: bigint) => ({
    memberId,
    paid: net > 0n ? net : 0n,
    owed: net < 0n ? -net : 0n,
    settledOut: 0n,
    settledIn: 0n,
    net,
  })
  const members = [member('a'), member('b')]

  it('maps one balance per member', () => {
    const map = balancesByMember(members, [bal('a', 5n), bal('b', -5n)])
    expect(map.get('a')?.net).toBe(5n)
    expect(map.get('b')?.net).toBe(-5n)
  })

  it.each([
    ['a missing balance', [bal('a', 0n)], 'missing balance'],
    ['a duplicate', [bal('a', 0n), bal('a', 0n), bal('b', 0n)], 'duplicate'],
    ['a stranger', [bal('a', 0n), bal('b', 0n), bal('x', 0n)], 'non-member'],
    ['nets off zero', [bal('a', 5n), bal('b', -4n)], 'sum to zero'],
  ])('rejects %s', (_, balances, message) => {
    expect(() => balancesByMember(members, balances)).toThrow(LedgerError)
    expect(() => balancesByMember(members, balances)).toThrow(message)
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

describe('microsecond timestamps', () => {
  it('keeps every microsecond, whatever the offset', () => {
    expect(timestampMicros('2024-03-18T14:00:00.1231+00:00')).toBe(
      1710770400123100n,
    )
    expect(timestampMicros('2024-03-18T14:00:00.123900+00:00')).toBe(
      1710770400123900n,
    )
    expect(timestampMicros('2024-03-18T16:00:00+02:00')).toBe(1710770400000000n)
    expect(timestampMicros('2024-03-18T14:00:00Z')).toBe(1710770400000000n)
  })

  it('rejects anything that is not a timestamp', () => {
    expect(() => timestampMicros('yesterday')).toThrow()
  })

  it('orders two entries in the same millisecond by microsecond, not id', () => {
    const at = (id: string, created_at: string) =>
      parseSettlementRow({ ...settlementRow, id, created_at })
    const items = buildActivity(
      [],
      [
        // "a" sorts first by id, but "z" is later by 800 microseconds.
        at('a', '2024-03-24T21:00:00.1231+00:00'),
        at('z', '2024-03-24T21:00:00.1239+00:00'),
      ],
      [],
      [],
    )
    expect(items.map((i) => i.id)).toEqual(['z', 'a'])
  })

  it('orders groups created in the same millisecond by microsecond', () => {
    expect(
      sortGroups([
        { id: 'a', createdAt: '2024-03-15T09:00:00.000100+00:00' },
        { id: 'z', createdAt: '2024-03-15T09:00:00.000900+00:00' },
      ]).map((g) => g.id),
    ).toEqual(['z', 'a'])
  })
})
