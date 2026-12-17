// @vitest-environment node
import { coffeeRun, FM_MEMBER_IDS } from '@/lib/money/fixtures'
import { UTF8_BOM } from './csv'
import {
  expenseCsvColumns,
  expensesToCsv,
  memberColumnHeaders,
  type CsvExpense,
  type CsvMember,
} from './expenses-csv'

/**
 * A minimal RFC 4180 reader, for round-trip checks only: quoted fields with
 * doubled quotes, CRLF records. Not for production use.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') {
        quoted = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      i++
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length > 0) throw new Error('unterminated record')
  return rows
}

const noBom = { bom: false } as const

const ids = {
  a: '00000000-0000-4000-8000-0000000000a1',
  b: '00000000-0000-4000-8000-0000000000b2',
  c: '00000000-0000-4000-8000-0000000000c3',
}

describe('expensesToCsv', () => {
  it('writes the fixed columns, then one share column per member, in order', () => {
    const members: CsvMember[] = [
      { id: ids.b, name: 'Bea' },
      { id: ids.a, name: 'Al' },
    ]
    const [header] = parseCsv(
      expensesToCsv({ groupCurrency: 'USD', members, expenses: [] }, noBom),
    )
    expect(header).toEqual([...expenseCsvColumns('USD'), 'Bea', 'Al'])
    expect(expenseCsvColumns('USD')).toEqual([
      'Date',
      'Description',
      'Amount',
      'Currency',
      'Amount (USD)',
      'Category',
      'Paid by',
      'Split type',
    ])
  })

  it('writes a row per expense with decimal amounts from minor units', () => {
    const members = Object.entries(FM_MEMBER_IDS)
      .filter(([, id]) => coffeeRun.members.some((m) => m.id === id))
      .map(([key, id]) => ({ id, name: key.replace('mem_', '') }))
    const expense: CsvExpense = {
      occurredOn: '2026-01-05',
      description: coffeeRun.description,
      amountMinor: coffeeRun.totalMinor,
      currency: coffeeRun.currency,
      groupAmountMinor: coffeeRun.totalMinor,
      category: 'Food & Drink',
      payerId: coffeeRun.payerId,
      splitType: 'equal',
      shares: new Map(Object.entries(coffeeRun.fmSplits)),
    }
    const rows = parseCsv(
      expensesToCsv(
        { groupCurrency: 'USD', members, expenses: [expense] },
        noBom,
      ),
    )
    expect(rows[1]).toEqual([
      '2026-01-05',
      'Morning coffee run',
      '24.50',
      'USD',
      '24.50',
      'Food & Drink',
      'noah',
      'Equal',
      '6.13',
      '6.13',
      '6.12',
      '6.12',
    ])
  })

  it('uses the currency’s minor units (JPY 0, KWD 3) and keeps bigint precision', () => {
    const members = [{ id: ids.a, name: 'Al' }]
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members,
        expenses: [
          row({
            amountMinor: 4850n,
            currency: 'JPY',
            shares: [[ids.a, 4850n]],
          }),
          row({
            amountMinor: 1234n,
            currency: 'KWD',
            shares: [[ids.a, 1234n]],
          }),
          row({
            amountMinor: 999_999_999_999_999n,
            currency: 'USD',
            shares: [[ids.a, 999_999_999_999_999n]],
          }),
        ],
      },
      noBom,
    )
    const rows = parseCsv(csv)
    expect(rows.slice(1).map((r) => [r[2], r[8]])).toEqual([
      ['4850', '4850'],
      ['1.234', '1.234'],
      ['9999999999999.99', '9999999999999.99'],
    ])
  })

  it('writes the group amount in the group currency’s minor units, under a header naming it', () => {
    const members = [{ id: ids.a, name: 'Al' }]
    const csv = expensesToCsv(
      {
        groupCurrency: 'KWD',
        members,
        expenses: [
          row({
            amountMinor: 4850n,
            currency: 'JPY',
            groupAmountMinor: 9_700n,
            shares: [[ids.a, 4850n]],
          }),
          row({
            amountMinor: 999_999_999_999_999n,
            currency: 'USD',
            groupAmountMinor: 999_999_999_999_999n,
            shares: [[ids.a, 999_999_999_999_999n]],
          }),
        ],
      },
      noBom,
    )
    const rows = parseCsv(csv)
    expect(rows[0].slice(2, 5)).toEqual(['Amount', 'Currency', 'Amount (KWD)'])
    expect(rows.slice(1).map((r) => r.slice(2, 5))).toEqual([
      ['4850', 'JPY', '9.700'],
      ['9999999999999.99', 'USD', '999999999999.999'],
    ])
  })

  it('leaves a member’s cell empty when they are not in the split, and 0 when their share is zero', () => {
    const members = [
      { id: ids.a, name: 'Al' },
      { id: ids.b, name: 'Bea' },
      { id: ids.c, name: 'Cy' },
    ]
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members,
        expenses: [
          row({
            splitType: 'exact',
            shares: [
              [ids.a, 1000n],
              [ids.c, 0n],
            ],
          }),
        ],
      },
      noBom,
    )
    expect(parseCsv(csv)[1].slice(7)).toEqual(['Exact', '10.00', '', '0.00'])
  })

  it.each([
    ['equal', 'Equal'],
    ['exact', 'Exact'],
    ['percentage', 'Percentage'],
    ['shares', 'Shares'],
  ] as const)('labels split type %s as %s', (splitType, label) => {
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members: [{ id: ids.a, name: 'Al' }],
        expenses: [row({ splitType, shares: [[ids.a, 1000n]] })],
      },
      noBom,
    )
    expect(parseCsv(csv)[1][7]).toBe(label)
  })

  it('writes an empty category cell for a null category', () => {
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members: [{ id: ids.a, name: 'Al' }],
        expenses: [row({ category: null, shares: [[ids.a, 1000n]] })],
      },
      noBom,
    )
    expect(parseCsv(csv)[1][5]).toBe('')
  })

  it('keeps the caller’s expense order (filtering and sorting are the caller’s job)', () => {
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members: [{ id: ids.a, name: 'Al' }],
        expenses: [
          row({ occurredOn: '2026-01-01', shares: [[ids.a, 1000n]] }),
          row({ occurredOn: '2026-03-01', shares: [[ids.a, 1000n]] }),
          row({ occurredOn: '2026-02-01', shares: [[ids.a, 1000n]] }),
        ],
      },
      noBom,
    )
    expect(
      parseCsv(csv)
        .slice(1)
        .map((r) => r[0]),
    ).toEqual(['2026-01-01', '2026-03-01', '2026-02-01'])
  })

  it('starts with a BOM by default', () => {
    const csv = expensesToCsv({
      groupCurrency: 'USD',
      members: [],
      expenses: [],
    })
    expect(csv.startsWith(UTF8_BOM)).toBe(true)
  })

  it('neutralises formula payloads in every user-text cell', () => {
    const members = [{ id: ids.a, name: '=cmd|"/c calc"!A1' }]
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members,
        expenses: [
          row({
            description: '@SUM(1+1)',
            category: '+evil',
            shares: [[ids.a, 1000n]],
          }),
        ],
      },
      noBom,
    )
    const rows = parseCsv(csv)
    expect(rows[0][8]).toBe(`'=cmd|"/c calc"!A1`)
    expect(rows[1][1]).toBe("'@SUM(1+1)")
    expect(rows[1][5]).toBe("'+evil")
    expect(rows[1][6]).toBe(`'=cmd|"/c calc"!A1`)
    // No raw cell in the file starts with a trigger character.
    for (const r of rows) {
      for (const cell of r) expect(cell).not.toMatch(/^[=+\-@\t\r\n]/)
    }
  })

  it('round-trips non-Latin names and a description with CRLF and quotes', () => {
    const members = [
      { id: ids.a, name: 'אבי' },
      { id: ids.b, name: '山田 花子' },
      { id: ids.c, name: 'Zoë, "Z"' },
    ]
    const description = 'Dinner at "Sakura"\r\nsecond line, with comma'
    const csv = expensesToCsv({
      groupCurrency: 'USD',
      members,
      expenses: [
        row({
          description,
          amountMinor: 3000n,
          payerId: ids.b,
          category: 'אוכל',
          shares: [
            [ids.a, 1000n],
            [ids.b, 1000n],
            [ids.c, 1000n],
          ],
        }),
      ],
    })
    expect(csv.startsWith(UTF8_BOM)).toBe(true)
    const rows = parseCsv(csv.slice(UTF8_BOM.length))
    expect(rows).toHaveLength(2)
    expect(rows[0].slice(8)).toEqual(['אבי', '山田 花子', 'Zoë, "Z"'])
    expect(rows[1]).toEqual([
      '2026-01-01',
      description,
      '30.00',
      'USD',
      '30.00',
      'אוכל',
      '山田 花子',
      'Equal',
      '10.00',
      '10.00',
      '10.00',
    ])
  })

  it('throws when the payer or a share names a member not in the list', () => {
    const members = [{ id: ids.a, name: 'Al' }]
    expect(() =>
      expensesToCsv({
        groupCurrency: 'USD',
        members,
        expenses: [row({ payerId: ids.b, shares: [[ids.a, 1000n]] })],
      }),
    ).toThrow(/unknown member/)
    expect(() =>
      expensesToCsv({
        groupCurrency: 'USD',
        members,
        expenses: [row({ shares: [[ids.b, 1000n]] })],
      }),
    ).toThrow(/unknown member/)
  })

  it('uses the same disambiguated label for "Paid by" as for the share column', () => {
    const members = [
      { id: ids.a, name: 'Sam' },
      { id: ids.b, name: 'Sam' },
    ]
    const csv = expensesToCsv(
      {
        groupCurrency: 'USD',
        members,
        expenses: [
          row({ payerId: ids.a, shares: [[ids.a, 1000n]] }),
          row({ payerId: ids.b, shares: [[ids.b, 1000n]] }),
        ],
      },
      noBom,
    )
    const rows = parseCsv(csv)
    expect(rows[0].slice(8)).toEqual(['Sam', 'Sam (2)'])
    expect(rows.slice(1).map((r) => r[6])).toEqual(['Sam', 'Sam (2)'])
  })

  it('throws on a duplicate member id', () => {
    expect(() =>
      expensesToCsv({
        groupCurrency: 'USD',
        members: [
          { id: ids.a, name: 'Al' },
          { id: ids.a, name: 'Al again' },
        ],
        expenses: [],
      }),
    ).toThrow(/duplicate member/)
  })
})

describe('memberColumnHeaders', () => {
  const fixed = expenseCsvColumns('USD')

  it('suffixes repeated names " (2)", " (3)" in member order', () => {
    expect(memberColumnHeaders(['Sam', 'Alex', 'Sam', 'Sam'], fixed)).toEqual([
      'Sam',
      'Alex',
      'Sam (2)',
      'Sam (3)',
    ])
  })

  it('skips a suffix another member already uses', () => {
    expect(memberColumnHeaders(['Sam', 'Sam (2)', 'Sam'], fixed)).toEqual([
      'Sam',
      'Sam (2)',
      'Sam (3)',
    ])
  })

  it('keeps member headers distinct from the fixed columns', () => {
    expect(
      memberColumnHeaders(['Date', 'Paid by', 'Amount (USD)'], fixed),
    ).toEqual(['Date (2)', 'Paid by (2)', 'Amount (USD) (2)'])
  })

  it('compares names as written to the file, after the formula guard', () => {
    // "=Alex" is written as "'=Alex", the same text as a member literally
    // named "'=Alex".
    expect(memberColumnHeaders(['=Alex', "'=Alex"], fixed)).toEqual([
      '=Alex',
      "'=Alex (2)",
    ])
    expect(memberColumnHeaders(["'=Alex", '=Alex'], fixed)).toEqual([
      "'=Alex",
      '=Alex (2)',
    ])
    expect(
      memberColumnHeaders(['=Alex', "'=Alex", "'=Alex (2)"], fixed),
    ).toEqual(['=Alex', "'=Alex (3)", "'=Alex (2)"])
  })

  it('writes distinct headers and payer labels for guard-colliding names', () => {
    const members = [
      { id: ids.a, name: '=Alex' },
      { id: ids.b, name: "'=Alex" },
      { id: ids.c, name: "'=Alex (2)" },
    ]
    const rows = parseCsv(
      expensesToCsv(
        {
          groupCurrency: 'USD',
          members,
          expenses: [row({ payerId: ids.b, shares: [[ids.b, 1000n]] })],
        },
        noBom,
      ),
    )
    const memberHeaders = rows[0].slice(8)
    expect(memberHeaders).toEqual(["'=Alex", "'=Alex (3)", "'=Alex (2)"])
    expect(new Set(rows[0]).size).toBe(rows[0].length)
    expect(rows[1][6]).toBe("'=Alex (3)")
  })

  it('treats names case-sensitively and does not trim them', () => {
    expect(memberColumnHeaders(['sam', 'Sam'], fixed)).toEqual(['sam', 'Sam'])
  })
})

function row(
  overrides: Partial<Omit<CsvExpense, 'shares'>> & {
    shares: [string, bigint][]
  },
): CsvExpense {
  return {
    occurredOn: '2026-01-01',
    description: 'Thing',
    amountMinor: 1000n,
    currency: 'USD',
    category: 'General',
    payerId: ids.a,
    splitType: 'equal',
    ...overrides,
    groupAmountMinor:
      overrides.groupAmountMinor ?? overrides.amountMinor ?? 1000n,
    shares: new Map(overrides.shares),
  }
}
