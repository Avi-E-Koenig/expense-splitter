// @vitest-environment node
import type { ActivityItem, ExpenseItem, SettlementItem } from './rows'
import {
  applyFilters,
  DEFAULT_FILTERS,
  filtersToSearch,
  isFiltering,
  parseFilters,
  toChartFilters,
} from './filters'

const ALEX = '00000000-0000-4000-8000-000000000001'
const SAM = '00000000-0000-4000-8000-000000000002'
const RILEY = '00000000-0000-4000-8000-000000000003'

const known = {
  categories: ['Food & Drink', 'Transport', 'Gear'],
  memberIds: [ALEX, SAM, RILEY],
}

describe('parseFilters', () => {
  it('reads every filter from the URL', () => {
    expect(
      parseFilters(
        {
          category: 'Food & Drink',
          from: '2024-03-01',
          to: '2024-03-31',
          member: ALEX,
          role: 'payer',
        },
        known,
      ),
    ).toEqual({
      filters: {
        category: 'Food & Drink',
        from: '2024-03-01',
        to: '2024-03-31',
        member: ALEX,
        role: 'payer',
      },
      rangeError: false,
    })
  })

  it('defaults to no filters', () => {
    expect(parseFilters({}, known)).toEqual({
      filters: DEFAULT_FILTERS,
      rangeError: false,
    })
  })

  it.each([
    ['an unknown category', { category: 'Nope' }],
    ['an empty category', { category: '' }],
    ['an unknown member', { member: '00000000-0000-4000-8000-0000000000ff' }],
    ['a malformed date', { from: '2024-3-1' }],
    ['an impossible date', { to: '2024-02-30' }],
    ['an unknown role', { role: 'owner' }],
    ['a repeated parameter', { category: ['Gear', 'Transport'] }],
  ])('drops %s', (_, params) => {
    expect(parseFilters(params, known).filters).toEqual(DEFAULT_FILTERS)
  })

  it('ignores a role without a member', () => {
    expect(parseFilters({ role: 'payer' }, known).filters.role).toBe('any')
  })

  it('flags from after to, and applies neither date', () => {
    expect(
      parseFilters({ from: '2024-04-01', to: '2024-03-01' }, known),
    ).toEqual({
      filters: { ...DEFAULT_FILTERS, from: '2024-04-01', to: '2024-03-01' },
      rangeError: true,
    })
  })

  it('accepts a single-day range', () => {
    expect(
      parseFilters({ from: '2024-03-05', to: '2024-03-05' }, known).rangeError,
    ).toBe(false)
  })
})

describe('filtersToSearch', () => {
  it('writes only the active filters, in a fixed order', () => {
    expect(
      filtersToSearch({
        category: 'Food & Drink',
        from: '2024-03-01',
        to: null,
        member: ALEX,
        role: 'any',
      }),
    ).toBe(`?category=Food+%26+Drink&from=2024-03-01&member=${ALEX}`)
  })

  it('writes the role only when it is not the default and a member is set', () => {
    expect(
      filtersToSearch({ ...DEFAULT_FILTERS, member: SAM, role: 'participant' }),
    ).toBe(`?member=${SAM}&role=participant`)
    expect(filtersToSearch({ ...DEFAULT_FILTERS, role: 'payer' })).toBe('')
  })

  it('round-trips through parseFilters', () => {
    const filters = {
      category: 'Gear',
      from: '2024-01-01',
      to: '2024-12-31',
      member: RILEY,
      role: 'participant' as const,
    }
    const search = new URLSearchParams(filtersToSearch(filters))
    expect(parseFilters(Object.fromEntries(search), known).filters).toEqual(
      filters,
    )
  })

  it('is empty with no filters', () => {
    expect(filtersToSearch(DEFAULT_FILTERS)).toBe('')
    expect(isFiltering(DEFAULT_FILTERS)).toBe(false)
  })
})

function expense(
  id: string,
  overrides: Partial<ExpenseItem> & { participants?: string[] } = {},
): ExpenseItem {
  const { participants = [ALEX, SAM], ...rest } = overrides
  return {
    kind: 'expense',
    id,
    description: id,
    payerId: ALEX,
    occurredOn: '2024-03-10',
    createdAt: '2024-03-10T10:00:00Z',
    amount: 1000n,
    currency: 'USD',
    groupAmount: 1000n,
    fxRate: '1',
    splitType: 'equal',
    recurring: null,
    notes: null,
    category: { name: 'Food & Drink', icon: 'utensils' },
    splits: participants.map((memberId) => ({
      expenseId: id,
      memberId,
      share: 500n,
      owed: 500n,
    })),
    ...rest,
  }
}

const settlement: SettlementItem = {
  kind: 'settlement',
  id: 'settle',
  from: SAM,
  to: ALEX,
  occurredOn: '2024-03-15',
  createdAt: '2024-03-15T10:00:00Z',
  amount: 500n,
  currency: 'USD',
  groupAmount: 500n,
  note: null,
}

const activity: ActivityItem[] = [
  expense('march-food-alex'),
  expense('march-transport-alex', {
    category: { name: 'Transport', icon: 'car' },
  }),
  expense('april-food-alex', { occurredOn: '2024-04-02' }),
  expense('march-food-sam', { payerId: SAM }),
  expense('march-food-riley-only', {
    payerId: RILEY,
    participants: [RILEY],
  }),
  settlement,
]

const ids = (items: ActivityItem[]) => items.map((i) => i.id)

describe('applyFilters', () => {
  it('combines category, date range and payer: Food & Drink in March paid by Alex', () => {
    expect(
      ids(
        applyFilters(activity, {
          category: 'Food & Drink',
          from: '2024-03-01',
          to: '2024-03-31',
          member: ALEX,
          role: 'payer',
        }),
      ),
    ).toEqual(['march-food-alex'])
  })

  it('matches a member as payer or participant by default', () => {
    expect(
      ids(applyFilters(activity, { ...DEFAULT_FILTERS, member: SAM })),
    ).toEqual([
      'march-food-alex',
      'march-transport-alex',
      'april-food-alex',
      'march-food-sam',
    ])
  })

  it('matches participants only', () => {
    expect(
      ids(
        applyFilters(activity, {
          ...DEFAULT_FILTERS,
          member: RILEY,
          role: 'participant',
        }),
      ),
    ).toEqual(['march-food-riley-only'])
  })

  it('keeps settlements in a date-only filter, and drops them otherwise', () => {
    const march = { ...DEFAULT_FILTERS, from: '2024-03-01', to: '2024-03-31' }
    expect(ids(applyFilters(activity, march))).toContain('settle')
    expect(
      ids(applyFilters(activity, { ...march, category: 'Food & Drink' })),
    ).not.toContain('settle')
    expect(
      ids(applyFilters(activity, { ...DEFAULT_FILTERS, member: SAM })),
    ).not.toContain('settle')
  })

  it('compares dates as YYYY-MM-DD text, both ends inclusive', () => {
    expect(
      ids(
        applyFilters(activity, {
          ...DEFAULT_FILTERS,
          from: '2024-04-02',
          to: '2024-04-02',
        }),
      ),
    ).toEqual(['april-food-alex'])
  })

  it('returns everything with no filters', () => {
    expect(applyFilters(activity, DEFAULT_FILTERS)).toEqual(activity)
  })
})

describe('toChartFilters', () => {
  it('passes the same filters to the charts', () => {
    expect(
      toChartFilters({
        category: 'Gear',
        from: '2024-01-01',
        to: null,
        member: SAM,
        role: 'payer',
      }),
    ).toEqual({
      categories: ['Gear'],
      from: '2024-01-01',
      memberIds: [SAM],
      memberRole: 'payer',
    })
    expect(toChartFilters(DEFAULT_FILTERS)).toEqual({})
  })
})
