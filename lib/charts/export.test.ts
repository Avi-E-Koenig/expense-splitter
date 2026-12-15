// @vitest-environment node
import fc from 'fast-check'
import {
  exportFileName,
  exportHeader,
  exportRange,
  slugify,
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
