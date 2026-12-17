// @vitest-environment node
import fc from 'fast-check'
import type { CurrencyCode } from '@/lib/money/currencies'
import {
  axisMoney,
  dayRange,
  memberLabels,
  centerMoney,
  minorStep,
  moneyAxis,
  expenseCount,
  money,
  percent,
  periodLabel,
  periodTick,
  toMajor,
} from './format'

describe('chart formatting', () => {
  it('formats exact amounts with the currency’s own decimals', () => {
    expect(money(123456n, 'USD')).toBe('$1,234.56')
    expect(money(84000n, 'JPY')).toBe('¥84,000')
  })

  it('shortens only a long total for the donut centre', () => {
    expect(centerMoney(160174n, 'USD')).toBe('$1,601.74')
    expect(centerMoney(1234567n, 'USD')).toBe('$12.3K')
    expect(centerMoney(999999999999999999n, 'USD')).toBe('$10,000T')
    expect(centerMoney(84000n, 'JPY')).toBe('¥84,000')
  })

  it('converts minor units to major for geometry', () => {
    expect(toMajor(123456n, 'USD')).toBe(1234.56)
    expect(toMajor(84000n, 'JPY')).toBe(84000)
    expect(toMajor(1234n, 'KWD')).toBe(1.234)
  })

  it('shortens axis amounts', () => {
    expect(axisMoney(0, 'USD', 500)).toBe('$0')
    expect(axisMoney(1500, 'USD', 500)).toBe('$1.5K')
    expect(axisMoney(2_000_000, 'JPY', 1_000_000)).toBe('¥2M')
    expect(axisMoney(1_250_000, 'USD', 50_000)).toBe('$1.25M')
  })

  it('labels a tiny axis in whole minor units, never all "$0"', () => {
    expect(moneyAxis(0.01, 'USD')).toEqual({
      ticks: [0, 0.01],
      labels: ['$0.00', '$0.01'],
    })
    expect(moneyAxis(0.05, 'USD').labels).toEqual([
      '$0.00',
      '$0.01',
      '$0.02',
      '$0.03',
      '$0.04',
      '$0.05',
    ])
    // JPY has no minor unit: no ¥0.5 ticks.
    expect(moneyAxis(3, 'JPY').ticks).toEqual([0, 1, 2, 3])
  })

  it("en-IN's lakh: 100,000 and 120,000 don't both read $1L", () => {
    const { ticks, labels } = moneyAxis(110_000, 'USD', 4, 'en-IN')
    expect(ticks).toEqual([0, 20_000, 40_000, 60_000, 80_000, 100_000, 120_000])
    expect(labels.slice(-2)).toEqual(['$1L', '$1.2L'])
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('never gives two ticks the same label or a sub-minor-unit step', () => {
    const currency = fc.constantFrom<CurrencyCode>('USD', 'JPY', 'KWD')
    // Locales whose compact units aren't en-US's thousands.
    const locale = fc.constantFrom('en-US', 'en-IN', 'ja-JP', 'de-DE', 'fr-FR')
    fc.assert(
      fc.property(
        currency,
        fc.bigInt({ min: 0n, max: 10n ** 15n }),
        fc.integer({ min: 1, max: 8 }),
        locale,
        (code, maxMinor, count, loc) => {
          const { ticks, labels } = moneyAxis(
            toMajor(maxMinor, code),
            code,
            count,
            loc,
          )
          expect(new Set(labels).size).toBe(labels.length)
          const unit = minorStep(code)
          for (const t of ticks) {
            const minor = t / unit
            expect(Math.abs(minor - Math.round(minor))).toBeLessThan(1e-6)
          }
        },
      ),
    )
  })

  it('rounds percentages to one decimal and never shows a tiny share as 0', () => {
    expect(percent(1 / 3)).toBe('33.3%')
    expect(percent(1)).toBe('100%')
    expect(percent(0)).toBe('0%')
    expect(percent(0.0004)).toBe('<0.1%')
  })

  it('names periods by granularity', () => {
    const bucket = {
      start: '2024-03-04',
      end: '2024-03-10',
      total: 0n,
      count: 0,
    }
    expect(periodLabel(bucket, 'day')).toBe('Mar 4, 2024')
    expect(periodLabel(bucket, 'week')).toBe('Mar 4\u2009–\u200910, 2024') // Intl's thin spaces
    expect(
      periodLabel(
        { ...bucket, start: '2024-03-01', end: '2024-03-31' },
        'month',
      ),
    ).toBe('March 2024')
    expect(periodTick(bucket, 'week')).toBe('Mar 4')
    expect(periodTick(bucket, 'month')).toBe('Mar 24')
  })

  // #176: Chrome's ICU pads the range dash with plain spaces, Node's with
  // thin ones; the server's text must be what the browser hydrates.
  it('writes a week the same in every runtime', () => {
    const week = (start: string, end: string) =>
      periodLabel({ start, end, total: 0n, count: 0 }, 'week')
    expect(week('2024-03-04', '2024-03-10')).toBe('Mar 4\u2009–\u200910, 2024')
    expect(week('2024-02-26', '2024-03-03')).toBe(
      'Feb 26\u2009–\u2009Mar 3, 2024',
    )
    expect(week('2024-12-30', '2025-01-05')).toBe(
      'Dec 30, 2024\u2009–\u2009Jan 5, 2025',
    )

    const range = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatRange')
    try {
      for (const browser of [
        'Feb 26 – Mar 3, 2024',
        'Feb 26\u202f–\u202fMar 3, 2024',
      ]) {
        range.mockReturnValueOnce(browser)
        expect(dayRange('2024-02-26', '2024-03-03')).toBe(
          'Feb 26\u2009–\u2009Mar 3, 2024',
        )
      }
    } finally {
      range.mockRestore()
    }
  })

  it('names a month clipped by a range by its real days', () => {
    const label = (start: string, end: string) =>
      periodLabel({ start, end, total: 0n, count: 0 }, 'month')
    expect(label('2024-03-20', '2024-03-31')).toBe(
      'Mar 20\u2009–\u200931, 2024',
    )
    expect(label('2024-02-01', '2024-02-10')).toBe('Feb 1\u2009–\u200910, 2024')
    expect(label('2024-02-01', '2024-02-29')).toBe('February 2024')
    expect(label('0099-12-01', '0099-12-31')).toBe('December 99')
  })

  it('names quarters, years, decades and centuries', () => {
    const b = (start: string, end: string) => ({
      start,
      end,
      total: 0n,
      count: 0,
    })
    expect(periodLabel(b('2024-04-01', '2024-06-30'), 'quarter')).toBe(
      'Q2 2024',
    )
    expect(periodTick(b('2024-04-01', '2024-06-30'), 'quarter')).toBe('Q2 2024')
    expect(periodLabel(b('2024-01-01', '2024-12-31'), 'year')).toBe('2024')
    expect(periodLabel(b('2020-01-01', '2029-12-31'), 'decade')).toBe(
      '2020 – 2029',
    )
    expect(periodTick(b('2020-01-01', '2029-12-31'), 'decade')).toBe('2020s')
    expect(periodLabel(b('1900-01-01', '1999-12-31'), 'century')).toBe(
      '1900 – 1999',
    )
    // Clipped by a range: its real days.
    expect(periodLabel(b('0001-01-01', '0099-12-31'), 'century')).toBe(
      'Jan 1, 1\u2009–\u2009Dec 31, 99',
    )
  })

  it('shortens member names to distinct labels', () => {
    expect(memberLabels(['Alex Chen', 'Bo'])).toEqual(['Alex Chen', 'Bo'])
    expect(
      memberLabels([
        'Maximiliana Wolfeschlegelsteinhausen',
        'Maximiliana Wolfe',
        'Maximiliana W',
      ]),
    ).toEqual(['Maximiliana… 1', 'Maximiliana… 2', 'Maximiliana W'])
  })

  it('never reuses a label a member already has as their name', () => {
    // A member literally named like a numbered label keeps it; the cut
    // names take the next free numbers.
    expect(
      memberLabels([
        'Maximiliana Wolfeschlegel',
        'Maximiliana Wolfe-Park',
        'Maximiliana… 1',
      ]),
    ).toEqual(['Maximiliana… 2', 'Maximiliana… 3', 'Maximiliana… 1'])
  })

  it('numbers several colliding groups apart, and same-named members', () => {
    expect(
      memberLabels([
        'Maximiliana Wolfeschlegel',
        'Samantha Rivera-Lopez',
        'Maximiliana Wolfe-Park',
        'Samantha Rivera-Ortiz',
        'Bo',
        'Bo',
      ]),
    ).toEqual([
      'Maximiliana… 1',
      'Samantha Ri… 1',
      'Maximiliana… 2',
      'Samantha Ri… 2',
      'Bo 1',
      'Bo 2',
    ])
  })

  it('never gives two members the same label, even adversarial names', () => {
    // Shared prefixes, names shaped like numbered labels, exact
    // duplicates, and suffixes that look like the counter.
    const piece = fc.constantFrom(
      'Sam ',
      'Samantha Rivera-',
      'Maximiliana',
      'Maximiliana…',
      '…',
      ' ',
      ' 1',
      ' 2',
      ' 10',
      'X',
      'Wolfeschlegelsteinhausen',
    )
    const name = fc.oneof(
      // Whole labels the function itself would make.
      fc.constantFrom('Maximiliana… 1', 'Maximiliana… 2', 'Bo 1', 'Sam R… 10'),
      fc
        .array(fc.oneof(piece, fc.string({ maxLength: 3 })), {
          minLength: 1,
          maxLength: 4,
        })
        .map((parts) => parts.join('')),
    )
    fc.assert(
      fc.property(fc.array(name, { maxLength: 15 }), (names) => {
        const labels = memberLabels(names)
        expect(labels).toHaveLength(names.length)
        expect(new Set(labels).size).toBe(labels.length)
        for (const label of labels) {
          expect([...label].length).toBeLessThanOrEqual(14)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('counts expenses', () => {
    expect(expenseCount(1)).toBe('1 expense')
    expect(expenseCount(2)).toBe('2 expenses')
  })
})
