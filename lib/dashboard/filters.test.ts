// @vitest-environment node
import type { ActivityItem, ExpenseItem, SettlementItem } from './rows'
import {
  applyFilters,
  canonicalSearch,
  DEFAULT_FILTERS,
  describeFilters,
  filterChips,
  withFilters,
  filtersToSearch,
  isDay,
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

  describe('category matching', () => {
    const pick = (categories: string[], category: string) =>
      parseFilters({ category }, { categories, memberIds: [] }).filters.category

    // U+A7DC (Unicode 16) lower-cases to ƛ in JS, but not in the database's
    // older case tables: two DB-distinct names that fold alike here.
    const pair = ['x\u019b', 'X\ua7dc']

    it('takes the exact name first', () => {
      expect(pick(pair, 'X\ua7dc')).toBe('X\ua7dc')
      expect(pick(pair, 'x\u019b')).toBe('x\u019b')
    })

    it('matches a different case or normalization when only one name fits', () => {
      expect(pick(['Caf\u00e9', 'Gear'], 'CAFE\u0301')).toBe('Caf\u00e9')
      expect(pick(['Food & Drink'], 'food & drink')).toBe('Food & Drink')
    })

    it('picks nothing when the folded name is ambiguous', () => {
      expect(pick(pair, 'X\u019b')).toBeNull()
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
    ['year 0000', { from: '0000-12-31' }],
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

describe('isDay', () => {
  it.each([
    ['0001-01-01', true],
    ['0000-12-31', false],
    ['0000-01-01', false],
    ['9999-12-31', true],
    ['2024-02-29', true],
    ['2023-02-29', false],
    ['2024-13-01', false],
    ['2024-00-10', false],
    ['2024-01-00', false],
  ])('%s → %s', (day, valid) => {
    expect(isDay(day)).toBe(valid)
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
    version: 1,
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

describe('describeFilters', () => {
  const names = new Map([
    [ALEX, 'Alex'],
    [SAM, 'Sam'],
  ])

  it('reads the combined filter as one phrase', () => {
    expect(
      describeFilters(
        {
          category: 'Food & Drink',
          from: '2024-03-01',
          to: '2024-03-31',
          member: ALEX,
          role: 'payer',
        },
        names,
      ),
    ).toBe('Food & Drink · Mar 1, 2024 – Mar 31, 2024 · paid by Alex')
  })

  it.each([
    [{ from: '2024-03-01' }, 'from Mar 1, 2024'],
    [{ to: '2024-03-31' }, 'until Mar 31, 2024'],
    [{ member: SAM }, 'involving Sam'],
    [{ member: SAM, role: 'participant' as const }, 'shared by Sam'],
  ])('describes %o', (partial, text) => {
    expect(describeFilters({ ...DEFAULT_FILTERS, ...partial }, names)).toBe(
      text,
    )
  })

  it('is empty with no filters', () => {
    expect(describeFilters(DEFAULT_FILTERS, names)).toBe('')
  })
})

describe('canonicalSearch', () => {
  it('is null when the URL is already canonical', () => {
    expect(canonicalSearch('', DEFAULT_FILTERS)).toBeNull()
    expect(
      canonicalSearch(`?member=${SAM}&role=payer`, {
        ...DEFAULT_FILTERS,
        member: SAM,
        role: 'payer',
      }),
    ).toBeNull()
  })

  it('gives the canonical query for empty, default or reordered params', () => {
    expect(
      canonicalSearch('?category=&from=&to=&member=&role=any', DEFAULT_FILTERS),
    ).toBe('')
    expect(
      canonicalSearch('?to=2024-03-31&from=2024-03-01', {
        ...DEFAULT_FILTERS,
        from: '2024-03-01',
        to: '2024-03-31',
      }),
    ).toBe('?from=2024-03-01&to=2024-03-31')
  })
  it('keeps the settle sheet and its pair (settleFrom/settleTo, #9)', () => {
    const settle = `add=settlement&settleFrom=${SAM}&settleTo=${ALEX}`
    const march = {
      ...DEFAULT_FILTERS,
      category: 'Food & Drink',
      from: '2024-03-01',
      to: '2024-03-31',
    }
    // Canonical filters plus the sheet: no redirect.
    expect(
      canonicalSearch(
        `?category=Food+%26+Drink&from=2024-03-01&to=2024-03-31&${settle}`,
        march,
      ),
    ).toBeNull()
    // Reordered or empty filters: the redirect keeps the sheet and pair.
    const redirect = canonicalSearch(
      `?${settle}&to=2024-03-31&from=2024-03-01&category=Food+%26+Drink&role=any`,
      march,
    )
    expect(redirect).not.toBeNull()
    const params = new URLSearchParams(redirect!)
    expect(params.get('add')).toBe('settlement')
    expect(params.get('settleFrom')).toBe(SAM)
    expect(params.get('settleTo')).toBe(ALEX)
    expect(params.get('from')).toBe('2024-03-01')
    expect(params.get('to')).toBe('2024-03-31')
    expect(params.get('category')).toBe('Food & Drink')
    expect(params.has('role')).toBe(false)
    // A filter chip's link keeps them too.
    expect(
      new URLSearchParams(
        withFilters(`?from=2024-03-01&${settle}`, DEFAULT_FILTERS),
      ).get('settleFrom'),
    ).toBe(SAM)
  })

  it('keeps other params, such as the open add-expense sheet', () => {
    expect(canonicalSearch('?add=expense', DEFAULT_FILTERS)).toBeNull()
    expect(
      canonicalSearch('?category=Gear&add=expense', {
        ...DEFAULT_FILTERS,
        category: 'Gear',
      }),
    ).toBeNull()
    expect(
      canonicalSearch('?category=&add=expense&member=', DEFAULT_FILTERS),
    ).toBe('?add=expense')
    expect(
      canonicalSearch('?to=2024-03-31&add=expense&from=2024-03-01', {
        ...DEFAULT_FILTERS,
        from: '2024-03-01',
        to: '2024-03-31',
      }),
    ).toBe('?add=expense&from=2024-03-01&to=2024-03-31')
  })
})

describe('withFilters', () => {
  it('replaces only the filter params', () => {
    expect(
      withFilters('?add=expense&category=Gear', {
        ...DEFAULT_FILTERS,
        to: '2024-01-31',
      }),
    ).toBe('?add=expense&to=2024-01-31')
    expect(withFilters('?category=Gear', DEFAULT_FILTERS)).toBe('')
  })
})

describe('filterChips', () => {
  const names = new Map([[ALEX, 'Alex']])
  const all = {
    category: 'Food & Drink',
    from: '2024-03-01',
    to: '2024-03-31',
    member: ALEX,
    role: 'payer' as const,
  }

  it('gives each active filter a chip that removes only it', () => {
    const chips = filterChips(all, names)
    expect(chips.map((c) => [c.key, c.label])).toEqual([
      ['category', 'Food & Drink'],
      ['from', 'from Mar 1, 2024'],
      ['to', 'until Mar 31, 2024'],
      ['member', 'paid by Alex'],
    ])
    expect(chips.map((c) => withFilters('?add=expense', c.without))).toEqual([
      `?add=expense&from=2024-03-01&to=2024-03-31&member=${ALEX}&role=payer`,
      `?add=expense&category=Food+%26+Drink&to=2024-03-31&member=${ALEX}&role=payer`,
      `?add=expense&category=Food+%26+Drink&from=2024-03-01&member=${ALEX}&role=payer`,
      '?add=expense&category=Food+%26+Drink&from=2024-03-01&to=2024-03-31',
    ])
  })

  it('has none with no filters', () => {
    expect(filterChips(DEFAULT_FILTERS, names)).toEqual([])
  })
})
