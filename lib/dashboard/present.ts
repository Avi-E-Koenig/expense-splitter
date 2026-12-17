/**
 * Display helpers for the dashboard. Pure, so server and tests agree.
 *
 * Amounts take the page's locale (#27: resolved on the server, the same
 * for the HTML and the hydrated page), en-US by default; never the
 * server's own environment, which could differ from the visitor's. Dates
 * stay en-US.
 */
import type { CurrencyCode } from '@/lib/money/currencies'
import { formatMoney } from '@/lib/money/format'
import { FALLBACK_LOCALE } from '@/lib/preferences/contract'

const LOCALE = FALLBACK_LOCALE

/**
 * An amount's magnitude, with its currency's own decimals (JPY 0, USD 2),
 * in `locale` (the page's number format, #27; en-US by default).
 */
export function money(
  minor: bigint,
  currency: CurrencyCode,
  locale: string = LOCALE,
): string {
  return formatMoney(minor < 0n ? -minor : minor, currency, locale)
}

export type Tone = 'owed' | 'owe' | 'settled'

export interface Position {
  tone: Tone
  /** '+', U+2212 '−' (a real minus, read as "minus"), or '' for zero. */
  sign: string
  amount: string
}

/** A net balance as tone + sign + magnitude: positive = others owe you. */
export function position(
  net: bigint,
  currency: CurrencyCode,
  locale: string = LOCALE,
): Position {
  const tone: Tone = net > 0n ? 'owed' : net < 0n ? 'owe' : 'settled'
  const sign = tone === 'owed' ? '+' : tone === 'owe' ? '−' : ''
  return { tone, sign, amount: money(net, currency, locale) }
}

const dayFormat = new Intl.DateTimeFormat(LOCALE, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

/** A `date` column ("2024-03-27") as "Mar 27, 2024", read as UTC so no
 * time zone moves it to the day before. */
export function formatDay(day: string): string {
  return dayFormat.format(new Date(`${day}T00:00:00Z`))
}

const fullDayFormat = new Intl.DateTimeFormat(LOCALE, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

/** A `date` column as "Thursday, December 17, 2026" (#88: the full date
 * behind a relative or short one). UTC, like formatDay. */
export function formatFullDay(day: string): string {
  return fullDayFormat.format(new Date(`${day}T00:00:00Z`))
}

/** YYYY-MM-DD in the runtime's own time zone (the browser's, on the
 * client): the user's calendar date. */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** The calendar day before `day` (YYYY-MM-DD). Pure date arithmetic on
 * the components: no time zone is involved. */
export function previousDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

/**
 * #88: "Today" / "Yesterday" for a `date` column, or null for any other
 * day (the short form). Both are calendar dates compared as strings, so
 * `today` decides whose day it is: the caller passes the viewer's
 * (localToday in the browser).
 */
export function relativeDay(
  day: string,
  today: string,
): 'Today' | 'Yesterday' | null {
  if (day === today) return 'Today'
  if (day === previousDay(today)) return 'Yesterday'
  return null
}

/**
 * #28: a member whose account was deleted stays in history by name only,
 * marked in words (so the mark is part of the accessible name, never a
 * colour alone). Every surface that names a member uses this mark.
 */
export const DELETED_ACCOUNT_MARK = '(deleted account)'

/** A member's name as shown, with the deleted-account mark if any. */
export function memberName(m: {
  name: string
  accountDeleted?: boolean
}): string {
  return m.accountDeleted ? `${m.name} ${DELETED_ACCOUNT_MARK}` : m.name
}

/** A member in a list of everyone (the filters): who is you or removed. */
export function memberLabel(m: {
  name: string
  isYou: boolean
  removed: boolean
  accountDeleted?: boolean
}): string {
  if (m.isYou) return `${m.name} (you)`
  if (m.removed) return `${memberName(m)} (removed)`
  return memberName(m)
}

export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('')
}

// WCAG relative luminance of a #RRGGBB colour.
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

/**
 * Black or white initials, whichever contrasts more with the member's
 * avatar colour (members pick any colour, so no fixed text colour passes
 * for all of them).
 */
export function avatarTextColor(background: string): '#000000' | '#FFFFFF' {
  const l = luminance(background)
  const onWhite = 1.05 / (l + 0.05)
  const onBlack = (l + 0.05) / 0.05
  return onWhite > onBlack ? '#FFFFFF' : '#000000'
}
