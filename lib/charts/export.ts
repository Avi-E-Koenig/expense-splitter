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

/**
 * Text that XML 1.0 can hold. Postgres text allows control characters
 * (U+0001, U+001B…) and JavaScript strings can hold lone surrogates; either
 * in an SVG makes the image fail to decode. Each becomes U+FFFD.
 */
export function xmlSafe(text: string): string {
  let safe = ''
  // for…of walks code points: a lone surrogate comes out on its own.
  for (const char of text) {
    safe += isXmlChar(char.codePointAt(0)!) ? char : REPLACEMENT
  }
  return safe
}

const REPLACEMENT = String.fromCodePoint(0xfffd)

/** XML 1.0's Char production. */
function isXmlChar(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  )
}

/** A text's width in pixels at some font (canvas measureText in the browser). */
export type Measure = (text: string) => number

/**
 * Greedy word wrap to `maxWidth`. A word wider than a whole line is broken
 * between characters (a 100-character group name with no spaces still
 * fits). Never returns an empty list.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: Measure,
): string[] {
  const lines: string[] = []
  let line = ''
  const push = (word: string) => {
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate) <= maxWidth) {
      line = candidate
      return
    }
    if (line) lines.push(line)
    line = ''
    // Too wide alone: break it by characters (code points, not halves of
    // a surrogate pair).
    let part = ''
    for (const char of word) {
      if (part && measure(part + char) > maxWidth) {
        lines.push(part)
        part = ''
      }
      part += char
    }
    line = part
  }
  // Breaks only at ordinary spaces: thin and no-break spaces (dates,
  // amounts) stay inside their word.
  for (const word of text.split(/[ \t\n\r]+/).filter(Boolean)) push(word)
  if (line || lines.length === 0) lines.push(line)
  return lines
}
