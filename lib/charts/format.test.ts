// @vitest-environment node
import {
  axisMoney,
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

  it('converts minor units to major for geometry', () => {
    expect(toMajor(123456n, 'USD')).toBe(1234.56)
    expect(toMajor(84000n, 'JPY')).toBe(84000)
    expect(toMajor(1234n, 'KWD')).toBe(1.234)
  })

  it('shortens axis amounts', () => {
    expect(axisMoney(0, 'USD')).toBe('$0')
    expect(axisMoney(1500, 'USD')).toBe('$1.5K')
    expect(axisMoney(2_000_000, 'JPY')).toBe('¥2M')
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
    expect(periodLabel(bucket, 'month')).toBe('March 2024')
    expect(periodTick(bucket, 'week')).toBe('Mar 4')
    expect(periodTick(bucket, 'month')).toBe('Mar')
  })

  it('counts expenses', () => {
    expect(expenseCount(1)).toBe('1 expense')
    expect(expenseCount(2)).toBe('2 expenses')
  })
})
