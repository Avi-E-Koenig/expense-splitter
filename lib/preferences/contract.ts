/**
 * Preferences (#27): the profile's shape, its defaults, and how the app
 * reads and writes it. The table and set_preferences (SECURITY DEFINER,
 * the caller's own row) are L1's migration
 * (docs/preferences.md); until it lands, reads fall back to the defaults.
 */
import { isCurrencyCode, type CurrencyCode } from '@/lib/money/currencies'

/** Number formats are styles, each shown as itself; 'auto' follows the request. */
export const NUMBER_FORMATS = [
  'auto',
  '1,234.56',
  '1.234,56',
  '1 234,56',
  "1'234.56",
] as const
export type NumberFormat = (typeof NUMBER_FORMATS)[number]

export const THEMES = ['system', 'light', 'dark'] as const
export type ThemePreference = (typeof THEMES)[number]

export interface Preferences {
  /** null: no preference (new groups start in USD). */
  defaultCurrency: CurrencyCode | null
  numberFormat: NumberFormat
  theme: ThemePreference
}

export const DEFAULT_PREFERENCES: Preferences = {
  defaultCurrency: null,
  numberFormat: 'auto',
  theme: 'system',
}

/** The locale each style formats with (Intl). */
export const STYLE_LOCALE: Record<Exclude<NumberFormat, 'auto'>, string> = {
  '1,234.56': 'en-US',
  '1.234,56': 'de-DE',
  '1 234,56': 'fr-FR',
  "1'234.56": 'de-CH',
}

/** Where nothing else says otherwise: static pages, and Auto without a header. */
export const FALLBACK_LOCALE = 'en-US'

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v)

/**
 * A profiles row (or nothing) → preferences: each field read on its own,
 * and anything missing or unknown is the default, so an old row or an
 * unexpected value never breaks a page.
 */
export function mergePreferences(row: unknown): Preferences {
  const r =
    row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
  return {
    defaultCurrency: isCurrencyCode(r.default_currency)
      ? r.default_currency
      : DEFAULT_PREFERENCES.defaultCurrency,
    numberFormat: isOneOf(NUMBER_FORMATS, r.number_format)
      ? r.number_format
      : DEFAULT_PREFERENCES.numberFormat,
    theme: isOneOf(THEMES, r.theme) ? r.theme : DEFAULT_PREFERENCES.theme,
  }
}

/**
 * The first locale of an Accept-Language header that Intl supports, or
 * the fallback. Quality values are honoured; '*' and malformed tags are
 * skipped.
 */
export function acceptLanguageLocale(
  header: string | null | undefined,
): string {
  if (!header) return FALLBACK_LOCALE
  const ranked = header
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';')
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      const quality = q ? Number(q.slice(2)) : 1
      return { tag: tag.trim(), quality, index }
    })
    .filter(
      (l) =>
        l.tag && l.tag !== '*' && Number.isFinite(l.quality) && l.quality > 0,
    )
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
  for (const { tag } of ranked) {
    try {
      const [supported] = Intl.NumberFormat.supportedLocalesOf(tag)
      if (supported) return supported
    } catch {
      // A malformed tag: try the next.
    }
  }
  return FALLBACK_LOCALE
}

/** The locale amounts format with, for this preference and request. */
export function resolveLocale(
  format: NumberFormat,
  acceptLanguage: string | null | undefined,
): string {
  return format === 'auto'
    ? acceptLanguageLocale(acceptLanguage)
    : STYLE_LOCALE[format]
}

/**
 * set_preferences' arguments: null leaves a field unchanged; for the
 * currency only, '' clears it back to "no preference".
 */
export interface SetPreferencesArgs {
  p_default_currency: CurrencyCode | '' | null
  p_number_format: NumberFormat | null
  p_theme: ThemePreference | null
}

/**
 * The arguments that change only the fields given. A currency of null
 * (in `changes`) means "clear it", sent as ''; a field left out is sent as
 * null, which set_preferences leaves as it is.
 */
export function preferenceArgs(
  changes: Partial<Preferences>,
): SetPreferencesArgs {
  return {
    p_default_currency:
      'defaultCurrency' in changes ? (changes.defaultCurrency ?? '') : null,
    p_number_format: changes.numberFormat ?? null,
    p_theme: changes.theme ?? null,
  }
}

/** set_preferences' own refusals (docs/preferences.md). */
export const PREFERENCE_ERRORS = [
  'NOT_AUTHENTICATED',
  'UNSUPPORTED_CURRENCY',
  'NUMBER_FORMAT_INVALID',
  'THEME_INVALID',
] as const
