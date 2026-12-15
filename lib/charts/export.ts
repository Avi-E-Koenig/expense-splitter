/**
 * PNG export of a chart: the parts that don't need a canvas. The file name
 * and header come from user data (the group's name), so the name is
 * slugified to ASCII and the header is only ever set as text nodes
 * (buildExportSvg), never parsed as markup.
 */
import type { CurrencyCode } from '@/lib/money/currencies'
import type { ChartExpense, ChartFilters } from './types'

/** What a chart export is labelled with. */
export interface ExportInfo {
  groupName: string
  currency: CurrencyCode
  /** "All expenses · Mar 15 – 27, 2024" */
  rangeLabel: string
  /** For the file name: "2024-03-15_2024-03-27", or "all". */
  rangeSlug: string
}

const MAX_SLUG = 60

/**
 * Lower-case ASCII words joined by dashes: accents dropped, everything
 * else (path separators, dots, quotes, emoji) a separator. Never empty.
 */
export function slugify(text: string, fallback = 'group'): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/, '')
  return slug || fallback
}

/** "trip-to-japan_spending-by-category_2024-03-15_2024-03-27.png" */
export function exportFileName(info: ExportInfo, chartTitle: string): string {
  return `${slugify(info.groupName)}_${slugify(chartTitle, 'chart')}_${info.rangeSlug}.png`
}

const LOCALE = 'en-US'
const fullDay = new Intl.DateTimeFormat(LOCALE, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const date = (day: string) => new Date(`${day}T00:00:00Z`)

/**
 * The range a chart shows, in words and as a file-name slug: the filter's
 * dates where set, otherwise the first and last expense shown.
 */
export function exportRange(
  expenses: readonly ChartExpense[],
  filters: ChartFilters = {},
): Pick<ExportInfo, 'rangeLabel' | 'rangeSlug'> {
  const days = expenses.map((e) => e.occurredOn).sort()
  const from = filters.from ?? days[0]
  const to = filters.to ?? days.at(-1)
  const scope =
    filters.categories?.length || filters.memberIds?.length
      ? 'Filtered expenses'
      : 'All expenses'
  if (!from || !to) {
    return { rangeLabel: `${scope} · none yet`, rangeSlug: 'all' }
  }
  const words =
    from === to
      ? fullDay.format(date(from))
      : fullDay.formatRange(date(from), date(to))
  return { rangeLabel: `${scope} · ${words}`, rangeSlug: `${from}_${to}` }
}

/** The header lines over an exported chart. */
export function exportHeader(
  info: ExportInfo,
  chartTitle: string,
): [string, string, string] {
  return [info.groupName, chartTitle, `${info.currency} · ${info.rangeLabel}`]
}
