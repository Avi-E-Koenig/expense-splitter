// @vitest-environment node
import fc from 'fast-check'
import {
  exportFileName,
  exportHeader,
  exportRange,
  slugify,
  wrapText,
  xmlSafe,
  type ExportInfo,
} from './export'
import type { ChartExpense } from './types'

const expense = (occurredOn: string): ChartExpense => ({
  kind: 'expense',
  id: occurredOn,
  payerId: 'a',
  occurredOn,
  groupAmount: 100n,
  category: { name: 'Food', icon: 'utensils' },
  splits: [{ memberId: 'a', owed: 100n }],
})

const info: ExportInfo = {
  groupName: 'Trip to Japan',
  currency: 'USD',
  rangeLabel: 'All expenses · Mar 15 – 27, 2024',
  rangeSlug: '2024-03-15_2024-03-27',
}

describe('slugify', () => {
  it('makes ASCII words joined by dashes', () => {
    expect(slugify('Trip to Japan')).toBe('trip-to-japan')
    expect(slugify('Café Zürich 2024!')).toBe('cafe-zurich-2024')
  })

  it('strips path characters and dot segments', () => {
    expect(slugify('../../etc/passwd')).toBe('etc-passwd')
    expect(slugify('a\\b:c*?"<>|d')).toBe('a-b-c-d')
  })

  it('never returns an empty slug', () => {
    expect(slugify('🎉🎉')).toBe('group')
    expect(slugify('   ', 'chart')).toBe('chart')
  })

  it('is always short, ASCII-safe and free of separators at the ends', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 200 }), (s) => {
        const slug = slugify(s)
        expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
        expect(slug.length).toBeLessThanOrEqual(60)
      }),
    )
  })
})

describe('export labels', () => {
  it('names the file by group, chart and range', () => {
    expect(exportFileName(info, 'Spending by category')).toBe(
      'trip-to-japan_spending-by-category_2024-03-15_2024-03-27.png',
    )
  })

  it('describes the range from the expenses, or the filter', () => {
    expect(exportRange([expense('2024-03-27'), expense('2024-03-15')])).toEqual(
      {
        rangeLabel: 'All expenses · Mar 15 – 27, 2024',
        rangeSlug: '2024-03-15_2024-03-27',
      },
    )
    expect(exportRange([expense('2024-03-15')])).toMatchObject({
      rangeLabel: 'All expenses · Mar 15, 2024',
    })
    expect(
      exportRange([expense('2024-03-15')], {
        from: '2024-03-01',
        categories: ['Food'],
      }),
    ).toMatchObject({
      rangeLabel: 'Filtered expenses · Mar 1 – 15, 2024',
      rangeSlug: '2024-03-01_2024-03-15',
    })
    expect(exportRange([])).toEqual({
      rangeLabel: 'All expenses · none yet',
      rangeSlug: 'all',
    })
  })

  it('puts group, chart, currency and range in the header', () => {
    expect(exportHeader(info, 'Paid vs share')).toEqual([
      'Trip to Japan',
      'Paid vs share',
      'USD · All expenses · Mar 15 – 27, 2024',
    ])
  })
})

describe('xmlSafe', () => {
  it('replaces characters XML 1.0 cannot hold, keeps the rest', () => {
    expect(xmlSafe('Trip\u0001 to\u001B Japan\u0000')).toBe('Trip� to� Japan�')
    expect(xmlSafe('lone \uD800 and \uDC00')).toBe('lone � and �')
    expect(xmlSafe('tab\tnew\nline 🎉 Zürich')).toBe('tab\tnew\nline 🎉 Zürich')
    expect(xmlSafe('￾￿')).toBe('��')
  })

  it('always yields text an XML parser accepts', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 50 }), (s) => {
        const safe = xmlSafe(s)
        expect(safe).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/)
        // No lone surrogates: encodeURIComponent throws on them.
        expect(() => encodeURIComponent(safe)).not.toThrow()
      }),
    )
  })
})

describe('wrapText', () => {
  // One pixel per character.
  const measure = (text: string) => [...text].length

  it('wraps words greedily', () => {
    expect(wrapText('Trip to the Japanese Alps', 10, measure)).toEqual([
      'Trip to',
      'the',
      'Japanese',
      'Alps',
    ])
  })

  it('keeps thin and no-break spaces inside a word', () => {
    expect(wrapText('Mar 15\u2009–\u200920, 2024', 100, measure)).toEqual([
      'Mar 15\u2009–\u200920, 2024',
    ])
  })

  it('breaks a word longer than a line', () => {
    expect(wrapText('a'.repeat(25), 10, measure)).toEqual([
      'a'.repeat(10),
      'a'.repeat(10),
      'a'.repeat(5),
    ])
  })

  it('every line fits and no text is lost', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'grapheme', maxLength: 120 }),
        fc.integer({ min: 4, max: 40 }),
        (text, width) => {
          const lines = wrapText(text, width, measure)
          expect(lines.length).toBeGreaterThan(0)
          for (const line of lines) {
            expect(measure(line)).toBeLessThanOrEqual(
              Math.max(width, ...[...line].map(() => 1)),
            )
          }
          expect(lines.join('').replace(/\s/g, '')).toBe(
            text.replace(/\s/g, ''),
          )
        },
      ),
    )
  })
})
